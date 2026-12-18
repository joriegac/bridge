#!/usr/bin/env node
// Self-test for the PromptPong MCP server. It calls no model: both halves are driven against a fake peer CLI that echoes
// the arguments and stdin it was given. On Windows the fake is a .cmd shim, so the cmd.exe quoting path is exercised.
// Run: node test/selftest.mjs
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SERVER = path.join(ROOT, 'server', 'server.mjs');
const WIN = process.platform === 'win32';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-selftest-'));
const CODEX_ID = '11111111-2222-3333-4444-555555555555';
const CLAUDE_ID = '66666666-7777-8888-9999-000000000000';

// ---------------------------------------------------------------- fake peer CLIs
fs.writeFileSync(path.join(tmp, 'fake-peer.js'), `
const kind = process.argv[2], args = process.argv.slice(3);
if (args.includes('--help')) { console.log('--restricted --strict-mcp-config --tools --system-prompt-snapshot'); process.exit(0); }
if (args.includes('--version')) { console.log('fake-peer 1.0'); process.exit(0); }
let stdin = '';
process.stdin.on('data', d => { stdin += d; }).on('end', () => {
  const report = JSON.stringify({ args, stdin, depth: process.env.CLAUDE_BRIDGE_DEPTH, limit: process.env.CLAUDE_BRIDGE_MAX_DEPTH,
    readOnly: process.env.CLAUDE_BRIDGE_READ_ONLY });
  if (kind === 'codex') {
    if (process.env.FAKE_EDIT === '1') require('node:fs').writeFileSync('tracked.txt', 'after\\n');
    const id = process.env.FAKE_ID || (args.includes('resume') ? args[args.indexOf('resume') + 1] : '${CODEX_ID}');
    console.log(JSON.stringify({ type: 'thread.started', thread_id: id }));
    console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: report } }));
    console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } }));
  } else {
    const id = process.env.FAKE_ID || (args.includes('--resume') && !args.includes('--fork-session') ? args[args.indexOf('--resume') + 1] : '${CLAUDE_ID}');
    console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: id, model: 'fake' }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: report, session_id: id }));
  }
});`);
function fakeBin(kind) {
  if (WIN) {
    const f = path.join(tmp, `fake-${kind}.cmd`);
    fs.writeFileSync(f, `@node "%~dp0fake-peer.js" ${kind} %*\r\n`);
    return f;
  }
  const f = path.join(tmp, `fake-${kind}`);
  fs.writeFileSync(f, `#!/bin/sh\nexec node "$(dirname "$0")/fake-peer.js" ${kind} "$@"\n`, { mode: 0o755 });
  return f;
}
const CODEX_BIN = fakeBin('codex'), CLAUDE_BIN = fakeBin('claude');

// ---------------------------------------------------------------- a minimal MCP client
const stateDir = (peer, extraEnv = {}) => path.join(tmp, `state-${peer}-${Object.keys(extraEnv).join('-') || 'default'}`);
function server(peer, extraEnv = {}, extraArgs = []) {
  const state = stateDir(peer, extraEnv);
  const child = spawn(process.execPath, [SERVER, '--peer', peer, ...extraArgs], {
    env: { ...process.env, CODEX_BIN, CLAUDE_BIN, CLAUDE_BRIDGE_STATE_DIR: state, CODEX_HOME: path.join(tmp, 'codex-home'),
      CLAUDE_CONFIG_DIR: path.join(tmp, 'claude-home'), ...extraEnv },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const seen = []; const waiting = new Map(); let buf = ''; let n = 0;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line); seen.push(msg);
      if (msg.id != null && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
    }
  });
  const write = obj => child.stdin.write(`${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n`);
  const request = (method, params) => new Promise(res => { const id = ++n; waiting.set(id, res); write({ jsonrpc: '2.0', id, method, params }); });
  const call = async (name, args = {}) => {
    const r = await request('tools/call', { name, arguments: args });
    return { ...r, text: r.result?.content?.map(c => c.text).join('\n') ?? '', isError: Boolean(r.result?.isError) };
  };
  return { child, seen, write, request, call, close: () => child.kill() };
}
const report = r => JSON.parse(r.text.split('\n\n')[0]); // the fake's answer is the first paragraph of the result

// ---------------------------------------------------------------- tests
let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log(`PASS  ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n      ${e.message}`); }
}
function check(cond, msg) { if (!cond) throw new Error(msg); }

const codex = server('codex');
await codex.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
codex.write({ jsonrpc: '2.0', method: 'notifications/initialized' });

await test('initialize offers the newest version for an unknown one, echoes a known one', async () => {
  const a = await codex.request('initialize', { protocolVersion: '2099-01-01', capabilities: {}, clientInfo: { name: 'x' } });
  const b = await codex.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x' } });
  check(a.result.protocolVersion === '2025-11-25', `got ${a.result.protocolVersion}`);
  check(b.result.protocolVersion === '2025-06-18', `got ${b.result.protocolVersion}`);
});
await test('tools/list returns the six codex tools', async () => {
  const r = await codex.request('tools/list', {});
  const names = r.result.tools.map(t => t.name).join(',');
  check(names === 'codex,codex_job,codex_review,codex_sessions,codex_history,codex_status', names);
});
await test('unknown tool is a JSON-RPC -32602 error', async () => {
  const r = await codex.request('tools/call', { name: 'nope', arguments: {} });
  check(r.error?.code === -32602, JSON.stringify(r));
});
await test('notifications get no reply; malformed JSON gets -32700; bad envelopes get -32600', async () => {
  const before = codex.seen.length;
  codex.write({ jsonrpc: '2.0', method: 'ping' });
  codex.write({ jsonrpc: '2.0', method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  codex.write('{not json');
  codex.write({ jsonrpc: '9.9', id: 'v', method: 'ping' });
  codex.write({ jsonrpc: '2.0', id: true, method: 'ping' });
  await codex.request('ping', {});
  const extra = codex.seen.slice(before);
  check(extra.length === 4, `expected 4 messages, got ${JSON.stringify(extra)}`);
  check(extra.some(m => m.error?.code === -32700 && m.id === null), 'no parse error reply');
  check(extra.some(m => m.error?.code === -32600 && m.id === 'v'), 'wrong jsonrpc version accepted');
  check(extra.some(m => m.error?.code === -32600 && m.id === null), 'boolean id accepted');
});
await test('a string "false" for a boolean argument is refused', async () => {
  const r = await codex.call('codex', { prompt: 'x', cwd: tmp, background: 'false' });
  check(r.isError && /background must be a boolean/.test(r.text), r.text);
});
await test('an empty job_ids list does not mean "all jobs"', async () => {
  const r = await codex.call('codex_job', { action: 'cancel', job_ids: [] });
  check(r.isError && /job_ids is empty/.test(r.text), r.text);
});
await test('a misspelled selection cannot cancel all jobs', async () => {
  const r = await codex.call('codex_job', { action: 'cancel', jobId: 'job-3' });
  check(r.isError && /Unknown argument/.test(r.text), r.text);
});
await test('a bare repository cannot be reviewed as a working tree', async () => {
  const bare = path.join(tmp, 'bare.git');
  execFileSync('git', ['init', '-q', '--bare', bare]);
  const r = await codex.call('codex_review', { cwd: bare });
  check(r.isError && /working tree/.test(r.text), r.text);
});
await test('missing revisions fail before a review starts', async () => {
  const repo = path.join(tmp, 'empty-worktree');
  execFileSync('git', ['init', '-q', repo]);
  const last = await codex.call('codex_review', { cwd: repo, scope: 'last_commit' });
  const branch = await codex.call('codex_review', { cwd: repo, scope: 'branch', base: 'missing' });
  check(last.isError && /no commit/.test(last.text), last.text);
  check(branch.isError && /Cannot compare/.test(branch.text), branch.text);
});
await test('change reports label diff hunks with the project file, including on Windows', async () => {
  const folder = path.join(tmp, 'editing');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'tracked.txt'), 'before\n');
  const peer = server('codex', { FAKE_EDIT: '1' });
  try {
    const run = await peer.call('codex', { cwd: folder, prompt: 'edit', permission_mode: 'workspace-write' });
    check(!run.isError && run.text.includes('--- a/tracked.txt\n+++ b/tracked.txt\n@@ ') && run.text.includes('-before\n+after'), run.text);
  } finally { peer.close(); }
});
await test('a job list masks credentials in the request and an existing session preview', async () => {
  const folder = path.join(tmp, 'previews');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'sessions.codex.json'), JSON.stringify({ [CLAUDE_ID]: { last_prompt: 'TOKEN=sensitive', last_result: 'password="sensitive value"' } }));
  const peer = server('codex', { CLAUDE_BRIDGE_STATE_DIR: folder });
  try {
    await peer.call('codex', { prompt: 'Authorization: Basic sensitive', cwd: tmp });
    for (const tool of ['codex_sessions', 'codex_job']) {
      const r = await peer.call(tool, { action: 'list' });
      check(!r.isError && r.text.includes('[redacted]') && !r.text.includes('sensitive'), r.text);
    }
  } finally { peer.close(); }
});
await test('resuming a conversation the bridge did not start is refused', async () => {
  const r = await codex.call('codex', { prompt: 'x', cwd: tmp, session: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' });
  check(r.isError && /not a session this bridge has run/.test(r.text), r.text);
});
await test('status finds the peer CLI', async () => {
  const r = await codex.call('codex_status');
  check(!r.isError && /fake-peer 1\.0/.test(r.text), r.text);
});
await test('a drive or filesystem root as cwd reaches the CLI intact', async () => {
  const root = path.parse(tmp).root;
  const r = await codex.call('codex', { prompt: 'hello', cwd: root });
  check(!r.isError, r.text);
  const { args, stdin } = report(r);
  check(args[args.indexOf('--cd') + 1] === root, `--cd got ${args[args.indexOf('--cd') + 1]}`);
  check(args.at(-1) === '-' && args.includes('--output-last-message'), `later arguments were damaged: ${JSON.stringify(args)}`);
  check(stdin.endsWith('hello'), 'prompt did not arrive on stdin');
});
await test('a folder with spaces and a trailing separator is passed resolved', async () => {
  const dir = path.join(tmp, 'with space'); fs.mkdirSync(dir, { recursive: true });
  const r = await codex.call('codex', { prompt: 'x', cwd: dir + path.sep });
  check(!r.isError, r.text);
  check(report(r).args[report(r).args.indexOf('--cd') + 1] === dir, JSON.stringify(report(r).args));
});
await test('a single string still works where a list is expected', async () => {
  const r = await codex.call('codex', { prompt: 'x', cwd: tmp, permission_mode: 'workspace-write', add_dirs: path.join(tmp, 'with space'), track_changes: false });
  check(!r.isError, r.text);
  check(report(r).args.includes('--add-dir'), JSON.stringify(report(r).args));
});
if (WIN) {
  await test('a folder name cmd.exe would misread is refused', async () => {
    const dir = path.join(tmp, 'R&D'); fs.mkdirSync(dir, { recursive: true });
    const r = await codex.call('codex', { prompt: 'x', cwd: dir });
    check(r.isError && /not allowed on this platform/.test(r.text), r.text);
  });
}
codex.close();

await test('a read-only task passes its depth limit on to the next server', async () => {
  const first = server('codex', { CLAUDE_BRIDGE_MAX_DEPTH: '1' });
  try {
    const r = await first.call('codex', { prompt: 'hello', cwd: tmp });
    const { depth, limit, readOnly } = report(r);
    check(depth === '1' && limit === '1' && readOnly === '1', r.text);
    const nested = server('claude', { CLAUDE_BRIDGE_DEPTH: depth, CLAUDE_BRIDGE_MAX_DEPTH: limit, CLAUDE_BRIDGE_READ_ONLY: readOnly });
    try {
      const denied = await nested.call('claude', { prompt: 'again', cwd: tmp });
      check(denied.isError && /Refusing nested call/.test(denied.text), denied.text);
    } finally { nested.close(); }
  } finally { first.close(); }
});

await test('a different session on resume or the same one on fork cannot replace the original', async () => {
  const folder = path.join(tmp, 'identity');
  fs.mkdirSync(folder);
  const file = path.join(folder, 'sessions.codex.json');
  const original = JSON.stringify({ [CODEX_ID]: { cwd: tmp, label: 'original' } });
  fs.writeFileSync(file, original);
  for (const fork of [false, true]) {
    const peer = server('codex', { CLAUDE_BRIDGE_STATE_DIR: folder, FAKE_ID: fork ? CODEX_ID : CLAUDE_ID });
    try {
      const r = await peer.call('codex', { prompt: 'follow-up', session: 'original', fork, label: 'replacement' });
      check(r.isError && /did not confirm/.test(r.text) && !/To reply/.test(r.text), r.text);
      check(fs.readFileSync(file, 'utf8') === original, 'a mismatched session changed the saved list');
    } finally { peer.close(); }
  }
});

await test('two independent servers can save, rename and forget sessions in one list', async () => {
  const settings = { CLAUDE_BRIDGE_STATE_DIR: path.join(tmp, 'concurrent') };
  const file = path.join(settings.CLAUDE_BRIDGE_STATE_DIR, 'sessions.codex.json');
  const peers = [CODEX_ID, CLAUDE_ID].map(FAKE_ID => server('codex', { ...settings, FAKE_ID }));
  try {
    const runs = await Promise.all(peers.map((p, i) => p.call('codex', { prompt: 'test', cwd: tmp, label: 'initial' + i })));
    for (const r of runs) check(!r.isError && !r.text.includes('not updated'), r.text);
    const changes = await Promise.all(peers.map((p, i) => p.call('codex_sessions', { action: 'rename', session: 'initial' + i, label: 'updated' + i })));
    for (const r of changes) check(!r.isError, r.text);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    check(saved[CODEX_ID]?.label === 'updated0' && saved[CLAUDE_ID]?.label === 'updated1', 'lost a concurrent edit');
    const removed = await peers[0].call('codex_sessions', { action: 'forget', session: 'updated1' });
    check(!removed.isError && Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))).join() === CODEX_ID, removed.text);
    check(!fs.existsSync(file + '.lock'), 'lock left after update');
  } finally { peers.forEach(p => p.close()); }
});

await test('a failed save warns the caller and leaves damaged or locked data alone', async () => {
  const folder = path.join(tmp, 'busy');
  fs.mkdirSync(folder);
  const file = path.join(folder, 'sessions.codex.json');
  const peer = server('codex', { CLAUDE_BRIDGE_STATE_DIR: folder });
  try {
    fs.writeFileSync(file, '{invalid');
    const r = await peer.call('codex', { prompt: 'question', cwd: tmp });
    check(!r.isError && r.text.includes('not updated') && !r.text.includes('To reply'), r.text);
    check(fs.readFileSync(file, 'utf8') === '{invalid' && !fs.existsSync(file + '.lock'), 'damaged list overwritten or locked');
    fs.writeFileSync(file, '{}');
    fs.writeFileSync(file + '.lock', 'another writer');
    const busy = await peer.call('codex', { prompt: 'question', cwd: tmp });
    check(!busy.isError && busy.text.includes('Session list is busy'), busy.text);
    check(fs.readFileSync(file + '.lock', 'utf8') === 'another writer' && fs.readFileSync(file, 'utf8') === '{}', 'overwrote a lock');
  } finally { peer.close(); }
});

const claude = server('claude', {}, ['--cwd-required']);
await claude.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '1' } });
await test('the Codex half requires cwd for a new conversation', async () => {
  const r = await claude.call('claude', { prompt: 'x' });
  check(r.isError && /cwd is required/.test(r.text), r.text);
});
await test('standing instructions reach Claude (command line, or stdin through a shim)', async () => {
  const r = await claude.call('claude', { prompt: 'do it', cwd: tmp, label: 'selftest' });
  check(!r.isError, r.text);
  const { args, stdin } = report(r);
  if (WIN) check(stdin.startsWith('[Claude Bridge note v1]') && !args.includes('--append-system-prompt'), 'note not sent on stdin');
  else check(args.includes('--append-system-prompt'), 'system prompt flag missing');
  check(stdin.includes('do it'), 'prompt missing');
});
await test('a resumed conversation does not reuse the first run\'s system prompt', async () => {
  const r = await claude.call('claude', { prompt: 'again', session: 'selftest' });
  check(!r.isError, r.text);
  const { args } = report(r);
  check(args.includes('--resume') && args[args.indexOf('--system-prompt-snapshot') + 1] === 'off', JSON.stringify(args));
});
await test('a Claude review runs restricted, without MCP servers, with a fixed tool list', async () => {
  fs.writeFileSync(path.join(tmp, 'a.txt'), 'x');
  const r = await claude.call('claude_review', { cwd: tmp, scope: 'files', paths: ['a.txt'] });
  check(!r.isError, r.text);
  const { args } = report(r);
  for (const f of ['--restricted', '--strict-mcp-config', '--tools']) check(args.includes(f), `${f} missing: ${JSON.stringify(args)}`);
});
claude.close();

// A preview saved while history was on must be dropped once history is off.
const quietEnv = { CLAUDE_BRIDGE_HISTORY: 'off' };
const quietDb = path.join(stateDir('claude', quietEnv), 'sessions.json');
fs.mkdirSync(path.dirname(quietDb), { recursive: true });
fs.writeFileSync(quietDb, JSON.stringify({ [CLAUDE_ID]: { cwd: tmp, turns: 1, updated: '2026-01-01T00:00:00Z', last_prompt: 'old secret', last_result: 'old answer' } }));
const quiet = server('claude', quietEnv, ['--cwd-required']);
await quiet.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '1' } });
await test('with history off, no preview is saved or shown, and an earlier one is dropped', async () => {
  const run = await quiet.call('claude', { prompt: 'secret plan', session: CLAUDE_ID });
  check(!run.isError, run.text);
  const db = JSON.parse(fs.readFileSync(quietDb, 'utf8'));
  check(db[CLAUDE_ID] && db[CLAUDE_ID].turns === 2, `session not updated: ${JSON.stringify(db)}`);
  check(!('last_prompt' in db[CLAUDE_ID]) && !('last_result' in db[CLAUDE_ID]), `previews still saved: ${JSON.stringify(db[CLAUDE_ID])}`);
  const r = await quiet.call('claude_sessions');
  check(!/last ask|secret/.test(r.text), r.text);
});
quiet.close();

const local = server('claude', { CLAUDE_BRIDGE_HISTORY: 'local' }, ['--cwd-required']);
await local.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '1' } });
await test('another conversation can only be continued in the project it belongs to', async () => {
  // A real-looking Claude Code transcript that belongs to another project.
  const other = path.join(tmp, 'other-project'); fs.mkdirSync(other, { recursive: true });
  const id = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  const dir = path.join(tmp, 'claude-home', 'projects', 'other-project'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), `${JSON.stringify({ type: 'user', sessionId: id, cwd: other, timestamp: '2026-01-01T00:00:00Z', message: { role: 'user', content: 'hello' } })}\n`);
  const wrong = await local.call('claude', { prompt: 'x', cwd: tmp, session: id });
  check(wrong.isError && /no readable transcript/.test(wrong.text), `continued in the wrong project: ${wrong.text}`);
  const right = await local.call('claude', { prompt: 'x', cwd: other, session: id });
  check(!right.isError && report(right).args.includes('--resume'), `refused in its own project: ${right.text}`);
});
local.close();

const relative = server('codex', { CODEX_BIN: path.join('bin', 'codex') });
await relative.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
await test('a relative CLI path is refused instead of being looked up from the project folder', async () => {
  const r = await relative.call('codex_status');
  check(r.isError && /NOT FOUND/.test(r.text), r.text);
});
relative.close();

// Claude Code passes the plugin's free-text "History access" option as CLAUDE_PLUGIN_OPTION_HISTORY.
const option = server('codex', { CLAUDE_PLUGIN_OPTION_HISTORY: ' Off ', CLAUDE_BRIDGE_HISTORY: 'local' });
await option.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
await test('the plugin option sets history (case and spaces ignored) and wins over the variable', async () => {
  const r = await option.call('codex_status');
  check(!r.isError && /History: off/.test(r.text), r.text);
  const h = await option.call('codex_history', { action: 'list' });
  check(h.isError && /History disabled/.test(h.text), h.text);
});
option.close();
const typo = server('codex', { CLAUDE_PLUGIN_OPTION_HISTORY: 'everything' });
await typo.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
await test('an unknown history value falls back to the safe default', async () => {
  const r = await typo.call('codex_status');
  check(!r.isError && /History: bridge sessions only/.test(r.text), r.text);
});
typo.close();

fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
console.log(failed ? `\n${failed} test(s) failed` : '\nAll tests passed');
process.exit(failed ? 1 : 0);
