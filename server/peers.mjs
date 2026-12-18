// The two agent CLIs the bridge can drive. An adapter turns a prepared run into a command line and folds
// that CLI's JSONL event stream into the job. Everything the two directions share lives in server.mjs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Codex has no flag for appending to the system prompt, so the bridge's standing instructions travel at
// the top of the prompt between these markers. history.mjs strips them again when reading transcripts.
export const NOTE_OPEN = '[Claude Bridge note v1]\n';
export const NOTE_CLOSE = '\n[End of Claude Bridge note]\n\n';

const brief = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };
const configDir = (env, name, fallback) => env[name] || path.join(os.homedir(), fallback);
// These git commands only read, except through --output=<file>, which the review's deny list blocks.
const READ_ONLY_GIT = ['Bash(git diff:*)', 'Bash(git show:*)', 'Bash(git log:*)', 'Bash(git status:*)', 'Bash(git merge-base:*)', 'Bash(git ls-files:*)', 'Bash(git blame:*)'];

const claude = {
  id: 'claude', title: 'Claude', vendor: 'Anthropic', product: 'Claude Code', defaultHost: 'OpenAI Codex',
  bin: env => env.CLAUDE_BIN || 'claude',
  defaultModel: env => env.CLAUDE_BRIDGE_MODEL || 'opus', // pinned: the CLI default may need extra credits on some plans
  stateDir: env => path.join(configDir(env, 'CODEX_HOME', '.codex'), 'claude-bridge'),
  sessionsFile: 'sessions.json',
  modes: bypass => ['default', 'plan', 'acceptEdits', ...(bypass ? ['bypassPermissions'] : [])],
  aliases: { 'read-only': 'plan', 'workspace-write': 'acceptEdits', 'danger-full-access': 'bypassPermissions' },
  defaultMode: 'default', editMode: 'acceptEdits', readOnlyMode: 'plan',
  readOnly: mode => mode === 'plan',
  toolRules: true, maxTurns: true,
  // A review runs restricted: no project, local or user settings files (so no repository hooks or permission grants),
  // no MCP servers, file tools confined to the working folders, and only the tools listed here.
  review: {
    permission_mode: 'default', allowed_tools: ['Read', 'Grep', 'Glob', ...READ_ONLY_GIT], disallowed_tools: ['Edit', 'Write', 'NotebookEdit', 'MultiEdit', 'Bash(*--output*)'],
    requires: ['--restricted', '--strict-mcp-config', '--tools'],
  },
  dropEnv: env => (env.CLAUDE_BRIDGE_KEEP_API_KEY === '1' ? [] : ['ANTHROPIC_API_KEY']), // bill the plan, not API credit
  modelHelp: fallback => `Claude model alias or ID, e.g. "opus", "sonnet", "haiku". Defaults to the session's model, else "${fallback}".`,
  modeHelp: modes => 'permission_mode: "default" (read/search; actions that need approval are refused unless listed in allowed_tools), '
    + '"plan" (read-only analysis and plans), "acceptEdits" (may also edit files)'
    + `${modes.includes('bypassPermissions') ? ', "bypassPermissions" (no permission checks; use only when the user asked)' : ''}. `
    + 'To let Claude run specific commands, list them in allowed_tools, e.g. ["Bash(npm test:*)", "Bash(git diff:*)"].',
  limitHint: 'This looks like a plan/usage limit: try model "sonnet", or have the user check `claude auth status` / re-run `claude auth login`.',

  // The prompt goes over stdin, so a variadic flag can't swallow it. Through a Windows .cmd shim the standing
  // instructions can't safely go on the command line, so they travel at the top of the prompt instead (as for Codex).
  command(job, system, shell, supports = () => false) {
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', job.mode];
    if (job.kind === 'review') args.push('--restricted', '--strict-mcp-config', '--tools', 'Read,Grep,Glob,Bash');
    if (job.model) args.push('--model', job.model);
    if (!shell) args.push('--append-system-prompt', system);
    if (job.resume) {
      args.push('--resume', job.resume);
      if (job.fork) args.push('--fork-session');
      // Each run brings its own instructions (a review after an edit task, say): don't reuse the first run's.
      if (supports('--system-prompt-snapshot')) args.push('--system-prompt-snapshot', 'off');
    }
    if (job.maxTurns) args.push('--max-turns', String(job.maxTurns));
    for (const d of job.addDirs) args.push('--add-dir', d);
    if (job.allowed.length) args.push('--allowedTools', ...job.allowed);
    if (job.disallowed.length) args.push('--disallowedTools', ...job.disallowed);
    return { args, stdin: (shell ? NOTE_OPEN + system + NOTE_CLOSE : '') + job.prompt + (job.reference || '') };
  },

  onEvent(job, ev, note) {
    if (ev.type === 'system' && ev.session_id) job.sessionId = ev.session_id;
    if (ev.type === 'system' && ev.subtype === 'init') {
      job.modelUsed = ev.model || job.modelUsed;
      note(`started (${job.modelUsed || job.model}, ${job.mode})`);
    } else if (ev.type === 'assistant') {
      for (const c of ev.message?.content || []) {
        if (c?.type === 'text' && c.text?.trim()) note(`says: ${brief(c.text, 160)}`);
        else if (c?.type === 'tool_use') {
          const i = c.input || {};
          note(`${c.name} ${brief(i.file_path || i.notebook_path || i.path || i.command || i.pattern || i.url || i.query || i.description || i.prompt || '', 120)}`.trim());
        }
      }
    } else if (ev.type === 'result') {
      job.sessionId = ev.session_id || job.sessionId;
      // A run cut short (for example error_max_turns) is not a success, whatever is_error says.
      const stopped = typeof ev.subtype === 'string' && ev.subtype !== 'success' ? ev.subtype : '';
      job.final = {
        ok: !ev.is_error && !stopped, result: typeof ev.result === 'string' ? ev.result : '', error: stopped,
        cost: ev.total_cost_usd, turns: ev.num_turns,
      };
    }
  },
};

const codex = {
  id: 'codex', title: 'Codex', vendor: 'OpenAI', product: 'Codex', defaultHost: 'Claude Code',
  bin: env => env.CODEX_BIN || 'codex',
  defaultModel: env => env.CLAUDE_BRIDGE_CODEX_MODEL || '', // empty: whatever the user's Codex config selects
  stateDir: env => path.join(configDir(env, 'CLAUDE_CONFIG_DIR', '.claude'), 'codex-bridge'),
  sessionsFile: 'sessions.codex.json', // never shares a file with the other direction, even under one state dir
  modes: bypass => ['read-only', 'workspace-write', ...(bypass ? ['danger-full-access'] : [])],
  aliases: { default: 'read-only', plan: 'read-only', acceptEdits: 'workspace-write', bypassPermissions: 'danger-full-access' },
  defaultMode: 'read-only', editMode: 'workspace-write', readOnlyMode: 'read-only',
  readOnly: mode => mode === 'read-only',
  toolRules: false, maxTurns: false,
  review: { permission_mode: 'read-only' },
  dropEnv: () => [],
  modelHelp: fallback => `Codex model ID. Defaults to the session's model, else ${fallback ? `"${fallback}"` : 'the model set in the Codex config'}.`,
  modeHelp: modes => 'permission_mode: "read-only" (default: Codex reads, searches and runs commands in a sandbox that cannot write), '
    + '"workspace-write" (may also edit files and run commands that write inside cwd and add_dirs; network stays off unless the Codex config allows it)'
    + `${modes.includes('danger-full-access') ? ', "danger-full-access" (no sandbox; use only when the user asked)' : ''}.`,
  limitHint: 'This looks like a plan/usage limit: have the user check `codex login status`, wait for the limit to reset, or pick another model.',

  // Options that belong to `codex exec` itself must come before the resume/fork subcommand.
  command(job, system) {
    job.scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-bridge-'));
    const args = ['exec', '--json', '--skip-git-repo-check', '--sandbox', job.mode, '--cd', job.cwd];
    if (job.model) args.push('--model', job.model);
    if (job.mode !== 'read-only') for (const d of job.addDirs) args.push('--add-dir', d); // read-only can read them anyway
    args.push('--output-last-message', path.join(job.scratch, 'last.txt'));
    if (job.resume) args.push(job.fork ? 'fork' : 'resume', job.resume);
    args.push('-');
    return { args, stdin: NOTE_OPEN + system + NOTE_CLOSE + job.prompt + (job.reference || '') };
  },

  onEvent(job, ev, note) {
    const item = ev.item && typeof ev.item === 'object' ? ev.item : {};
    if (ev.type === 'thread.started') {
      job.sessionId = ev.thread_id || job.sessionId;
      note(`started (${job.model || 'default model'}, ${job.mode})`);
    } else if (ev.type === 'turn.started') {
      // A completed earlier turn cannot vouch for an interrupted follow-up.
      job.turnDone = false;
      job.turnFailed = job.streamError = job.lastMessage = '';
    } else if (ev.type === 'item.started' && item.type === 'command_execution') note(`runs: ${brief(item.command, 120)}`);
    else if (ev.type === 'item.completed') {
      if (item.type === 'agent_message' && typeof item.text === 'string' && item.text.trim()) {
        if (item.phase !== 'commentary') job.lastMessage = item.text; // older versions omit phase
        note(`says: ${brief(item.text, 160)}`);
      } else if (item.type === 'file_change') note(`edits: ${brief((Array.isArray(item.changes) ? item.changes : []).map(c => c?.path).filter(Boolean).join(', '), 120)}`);
      else if (item.type === 'mcp_tool_call') note(`tool: ${brief(`${item.server || ''}.${item.tool || ''}`, 80)}`);
      else if (item.type === 'web_search') note(`searches: ${brief(item.query, 120)}`);
      else if (item.type === 'error') job.streamError = String(item.message || '');
    } else if (ev.type === 'turn.completed') { job.turnDone = true; job.turnFailed = ''; job.usage = ev.usage; }
    else if (ev.type === 'turn.failed') { job.turnDone = false; job.turnFailed = String(ev.error?.message || 'the turn failed'); }
    else if (ev.type === 'error') job.streamError = String(ev.message || ''); // may be a retry notice: only fatal if no turn completes
  },

  // Codex reports no single result event, so the outcome is assembled when the process exits.
  finalize(job) {
    let last = job.lastMessage || '';
    if (job.scratch) {
      try { last = fs.readFileSync(path.join(job.scratch, 'last.txt'), 'utf8').trim() || last; } catch { /* not written */ }
      try { fs.rmSync(job.scratch, { recursive: true, force: true }); }
      catch { job.notes?.push(`Could not remove the temporary answer folder ${job.scratch}.`); }
      job.scratch = null;
    }
    const u = job.usage && typeof job.usage === 'object' ? job.usage : null;
    const tokens = u && Number.isFinite(u.input_tokens) && Number.isFinite(u.output_tokens) ? `${u.input_tokens} in / ${u.output_tokens} out tokens` : undefined;
    // A zero exit code or a partial answer alone does not prove that the turn finished.
    if (job.turnDone && last) job.final = { ok: true, result: last, tokens };
    else if (job.turnDone) job.final = { ok: false, result: '', error: 'Codex completed its turn without a final answer' };
    else if (job.turnDone === false || job.streamError || last) {
      job.final = { ok: false, result: last, error: job.turnFailed || job.streamError || 'Codex stopped before turn.completed' };
    }
  },
};

export const PEERS = { claude, codex };
