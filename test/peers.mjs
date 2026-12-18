#!/usr/bin/env node
// Run with node test/peers.mjs. All peer events and local transcripts below are synthetic.
import fs from 'node:fs';
import path from 'node:path';
import { clean, historyStore } from '../server/history.mjs';
import { PEERS } from '../server/peers.mjs';
import { folder } from './helpers.mjs';

function check(ok, message) {
  if (!ok) throw new Error(message);
}
async function test(name, fn) {
  await fn();
  console.log('PASS  ' + name);
}

const started = { type: 'turn.started' };
const completed = { type: 'turn.completed', usage: { input_tokens: 13, output_tokens: 7 } };
const message = (text, phase) => ({ type: 'item.completed', item: { type: 'agent_message', text, phase } });
const progress = message('Looking into it', 'commentary');
const answer = message('The answer', 'final_answer');
const problem = { type: 'error', message: 'Connection lost' };

function run(events, saved) {
  const job = {};
  if (saved !== undefined) {
    job.scratch = folder('scratch');
    fs.writeFileSync(path.join(job.scratch, 'last.txt'), saved);
  }
  const scratch = job.scratch;
  for (const event of events) PEERS.codex.onEvent(job, event, () => {});
  PEERS.codex.finalize(job, 0);
  if (scratch) check(!fs.existsSync(scratch), 'temporary answer retained');
  return job.final;
}

await test('Codex requires a completed turn and an answer even after a zero exit', () => {
  const interrupted = run([started, progress, problem]);
  check(!interrupted.ok && !interrupted.result && interrupted.error === problem.message, 'lost the stream error');
  check(!run([started, progress]).ok, 'accepted progress after the CLI stopped');
  check(!run([started, answer]).ok, 'accepted partial text');
  check(!run([started, progress, completed]).ok, 'accepted commentary as the answer');
  check(!run([started, completed], '  ').ok, 'accepted a blank answer');
  check(!run([started, answer, completed, started, problem]).ok, 'reused an earlier turn');
  const failed = run([started, answer, { type: 'turn.failed', error: { message: 'Stopped' } }]);
  check(!failed.ok && failed.error === 'Stopped', 'ignored turn.failed');
});

await test('Codex can recover from a transient error and use a saved or streamed answer', () => {
  const result = run([started, problem, progress, answer, completed]);
  check(result.ok && result.result === answer.item.text && result.tokens === '13 in / 7 out tokens', 'lost answer or usage');
  check(run([started, message('Older CLI'), completed]).result === 'Older CLI', 'ignored a message without phase');
  check(run([started, progress, completed], 'Final\n').result === 'Final', 'missed saved answer');
  check(run([started, message('Earlier'), completed], 'Final\n').result === 'Final', 'returned an earlier message');
  check(!run([started, progress], 'Partial').ok, 'accepted a saved answer without turn.completed');
});

await test('history masks entire quoted credentials, token assignments and authorization headers', () => {
  const data = { password: 'multiple "quoted" words', api_key: 'one, two', normal: 'keep' };
  const masked = JSON.parse(clean(JSON.stringify(data)));
  check(masked.password === '[redacted]' && masked.api_key === '[redacted]' && masked.normal === 'keep', 'JSON masking failed');
  check(clean("SECRET_KEY='multi word' TOKEN=abc MAX_TOKENS=90") === "SECRET_KEY='[redacted]' TOKEN=[redacted] MAX_TOKENS=90", 'environment masking failed');
  check(clean('password="truncated value') === 'password="[redacted]"', 'preview leaked a partial value');
  for (const scheme of ['Basic', 'Bearer', 'Token']) {
    check(clean('Authorization: ' + scheme + ' opaque') === 'Authorization: ' + scheme + ' [redacted]', 'authorization masking failed');
  }
});

const codexHome = folder('codex');
const cwd = folder('project');
const other = folder('other');
const session = '12345678-1111-2222-3333-444444444444';
const foreign = '12345678-5555-6666-7777-888888888888';
const sessions = path.join(codexHome, 'sessions');
fs.mkdirSync(sessions);
const store = historyStore(() => ({ [session]: { cwd } }), { codexHome, mode: 'local' }, 'codex');
const meta = id => ({ type: 'session_meta', payload: { id, cwd } });
const user = message => ({ type: 'event_msg', payload: { type: 'user_message', message } });
const write = rows => fs.writeFileSync(path.join(sessions, session + '.jsonl'), rows.map(row => JSON.stringify(row)).join('\n'));

await test('a known filename cannot substitute for matching Codex session metadata', async () => {
  for (const head of [meta(foreign), { type: 'turn_context', payload: { cwd } }]) {
    write([head, user('different conversation')]);
    const list = await store.history({ action: 'list' });
    check(!list.items.length, 'read an unrelated transcript through the session list');
    const local = await store.history({ action: 'list', scope: 'local', cwd });
    check(!local.items.length, 'allowed an incorrect local resume target');
  }
});

await test('local history and attached references respect the requested folder and mask secrets', async () => {
  write([meta(session), user('password="multi word"'), { type: 'turn_context', payload: { cwd: other } }, user('unrelated')]);
  const selection = { scope: 'local', cwd, session };
  const page = await store.history({ ...selection, action: 'read' });
  check(page.items.length === 1 && page.items[0].text === 'password="[redacted]"', 'wrong local excerpt');
  const reference = await store.context([{ ...selection, start: 1, count: 1 }]);
  const [attached] = JSON.parse(reference.split('\n').at(-1));
  check(attached.messages.length === 1 && attached.messages[0].text === page.items[0].text, 'unmasked reference');
});
