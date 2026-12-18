#!/usr/bin/env node
// Free tests for the directory edition (directory/promptpong). They call no model and need no Codex.
// 1. The package holds only what it should, and its listing details are right.
// 2. Every command the skills teach is safe, and works in the shells on this computer. The commands are taken from the
//    SKILL.md files themselves and run against a stand-in Codex that refuses what the real one refuses.
// Run: node test/directory.mjs
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, PLUGIN, WIN, folder, fakeCodex, makeRepo, envWith, pool } from './helpers.mjs';

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
function check(cond, msg) { if (!cond) throw new Error(msg); }
const same = (got, want, what) => check(JSON.stringify(got) === JSON.stringify(want), `${what}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`);
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8').replace(/\r\n/g, '\n');

// PowerShell ends a here-string at a line that starts with one of these marks and an @.
const MARKS = ["'", '\u2018', '\u2019', '\u201A', '\u201B'];
const SKILLS = { codex: read(PLUGIN, 'skills', 'codex', 'SKILL.md'), 'codex-review': read(PLUGIN, 'skills', 'codex-review', 'SKILL.md') };
const blocks = (text, lang) => [...text.matchAll(new RegExp('^```' + lang + '\\n([\\s\\S]*?)^```$', 'gm'))].map(m => m[1]);
const FILTER = '^[^"]"type":"(thread|turn|error|item.completed","item":[^"]"id":"[^"]*","type":"(agent_message|file_change|error))';
// Every Bash command that runs Codex: a whole block when it has a prompt, otherwise each line. `part` is Codex's own part.
const commands = Object.entries(SKILLS).flatMap(([skill, text]) => blocks(text, 'bash').flatMap(b => (b.includes('<<') ? [b] : b.match(/^codex exec .+\n/gm) ?? []))
  .map(bash => ({ skill, bash, part: /codex exec .+?(?= \| )/.exec(bash)?.[0] })).filter(c => c.part));

// Every Git command. `git -C 'FOLDER'` is only the start of one, for a project in another folder.
const gitCommands = [...new Set(Object.values(SKILLS).flatMap(t => [...t.matchAll(/(?:^|`)(git [^`\n]+)/gm)].map(m => m[1])))].filter(c => c !== "git -C 'FOLDER'");

// ---------------------------------------------------------------- 1. the package
const listFiles = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
  check(!e.isSymbolicLink(), `${e.name} is a link`);
  return e.isDirectory() ? listFiles(path.join(dir, e.name)).map(f => `${e.name}/${f}`) : [e.name];
});
test('the package holds only Markdown, the license, the manifest and the icon', () => same(listFiles(PLUGIN).sort(), [
  '.claude-plugin/icon.png', '.claude-plugin/plugin.json', 'LICENSE', 'PRIVACY.md', 'README.md', 'skills/codex-review/SKILL.md', 'skills/codex/SKILL.md',
], 'unexpected file list'));

test('the manifest matches the full edition and points at real files', () => {
  const m = JSON.parse(read(PLUGIN, '.claude-plugin', 'plugin.json')), full = JSON.parse(read(ROOT, '.claude-plugin', 'plugin.json'));
  same([m.name, m.version, m.license, m.author], [full.name, full.version, full.license, full.author], 'name, version, license or author differ');
  for (const key of ['homepage', 'documentationUrl', 'privacyPolicyUrl']) {
    const file = /^https:\/\/github\.com\/joriegac\/promptpong\/(?:blob|tree)\/main\/(.+)$/.exec(m[key])?.[1];
    check(file && fs.existsSync(path.join(ROOT, file)), `${key} points at nothing: ${m[key]}`);
  }
  const png = fs.readFileSync(path.join(PLUGIN, m.icon));
  same([png.readUInt32BE(16), png.readUInt32BE(20)], [512, 512], 'icon size');
  check(png.equals(fs.readFileSync(path.join(ROOT, 'assets', 'icons', 'promptpong-512.png'))), 'the icon differs from assets/icons');
});

test('no hidden text: invisible characters or HTML comments', () => {
  for (const f of listFiles(PLUGIN).filter(f => /\.(md|json)$/.test(f))) {
    const text = read(PLUGIN, f);
    check(!/[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]|[\u{E0000}-\u{E007F}]/u.test(text), `${f} has invisible characters`);
    check(!text.includes('<!--'), `${f} has an HTML comment`);
  }
});

// The directory refuses a version in which a file that plugin.json links to, such as the README, names a bundled image.
test('only the manifest names the icon', () => same(listFiles(PLUGIN).filter(f => /\.(md|json)$/.test(f) && read(PLUGIN, f).includes('icon.png')), ['.claude-plugin/plugin.json'], 'files that name it'));

test('links between the documents work', () => {
  for (const f of ['README.md', 'PRIVACY.md']) {
    for (const [, target] of read(PLUGIN, f).matchAll(/\]\((?!https?:|#)([^)#]+)[^)]*\)/g)) check(fs.existsSync(path.join(PLUGIN, target)), `${f} links to a missing file: ${target}`);
  }
});

for (const [name, text] of Object.entries(SKILLS)) {
  test(`${name}: the description is valid and says when not to use the skill`, () => {
    const [, front] = /^---\n([\s\S]*?)\n---\n/.exec(text) ?? [];
    const fields = Object.fromEntries((front ?? '').split('\n').map(l => [l.slice(0, l.indexOf(': ')), l.slice(l.indexOf(': ') + 2)]));
    same(Object.keys(fields), ['name', 'description'], 'frontmatter fields');
    same(fields.name, name, 'skill name');
    check(fields.description.length <= 1024 && !fields.description.includes(': '), 'description too long, or has ": "');
    check(/explicitly ask/.test(fields.description) && /\bNot for\b/.test(fields.description), 'the description must limit when the skill runs');
  });

  test(`${name}: every Codex command names a safe sandbox and folder, and filters its output`, () => {
    for (const line of text.match(/^.*codex exec .*$/gm).filter(l => !l.startsWith('-'))) {
      const c = line.slice(line.indexOf('codex exec'));
      check(/^codex exec --json -s (read-only|workspace-write) -C '[^']+' /.test(c), `no sandbox and folder first: ${c}`);
      check(name !== 'codex-review' || c.includes('-s read-only'), `a review must be read-only: ${c}`);
      same(/(?:grep --line-buffered -E|Select-String -CaseSensitive -Pattern) '([^']+)'/.exec(c)?.[1], FILTER, `the filter is missing or differs: ${c}`);
    }
  });

  test(`${name}: the options are a fixed set, and the risky ones are ruled out by every name they have`, () => {
    const used = ['--json', '--uncommitted', '--base', '--commit', '--skip-git-repo-check', /* grep and Git */ '--line-buffered', '--short', '--branch', '--untracked-files', '--stat', '--name-status', '--first-parent', '--format', '--all'];
    for (const part of text.split(/\n(?=- |\n|\|)/)) for (const [o] of part.matchAll(/(?<![\w-])--[a-z][a-z-]*|danger-full-access/g)) check(used.includes(o) || /\bNever (pass|use)\b/.test(part), `${o} is used outside a "Never" rule: ${part}`);
    const rule = text.split(/\n(?=- |\n)/).find(p => /\bNever pass\b/.test(p)) ?? '';
    for (const o of ['--dangerously-bypass-approvals-and-sandbox', '--yolo', '--approve-for-me', '--not-so-yolo', '--dangerously-bypass-hook-trust', '--trust', '--ignore-rules', '--ignore-user-config', '--add-dir', '`-c`']) check(rule.includes(o), `the rule no longer names ${o}`);
  });

  test(`${name}: model and reasoning options are quoted and constrained`, () => {
    const pattern = text.match(/`(\^\[A-Za-z0-9\][^`]+\$)`/)?.[1];
    check(pattern && text.includes("-m 'MODEL'"), 'missing model rule');
    const valid = new RegExp(pattern);
    for (const id of ['gpt-6.3-astra', 'provider/my_model:beta']) check(valid.test(id), `valid model rejected: ${id}`);
    for (const id of ['-s', 'x;echo', "a'b", 'x y', 'x$(echo)', 'a\nb']) check(!valid.test(id), `unsafe model allowed: ${id}`);
    check(text.includes("-c 'model_reasoning_effort=LEVEL'") && !text.includes('-c model_reasoning_effort='), 'unquoted reasoning option');
    const level = text.match(/`(\^\[a-z\]\+\$)`/)?.[1], allowed = l => new RegExp(level).test(l);
    check(level && ['low', 'xhigh', 'max', 'ultra'].every(allowed) && !['', 'High', 'x y', 'a;b', "a'b", '$(b)'].some(allowed), 'missing reasoning rule');
  });

  test(`${name}: it covers shell quoting and every mark that ends a prompt early in PowerShell`, () => {
    check(text.includes("'\\''") && text.includes('double each embedded single quotation mark'), 'missing argument quoting rules');
    same(MARKS.filter(q => !text.includes(`\`${q}@\``)), [], 'marks missing');
  });
}

// ---------------------------------------------------------------- 2. the commands, for real
// Text that would do damage, or arrive broken, if any shell interpreted it. The lines with a mark and an @ have the space in
// front that the skills ask for.
const PROMPT = ['Is this safe? $(touch PWNED) `touch PWNED` ; touch PWNED', `"double" 'single' \\n \\\\ %PATH% $HOME $env:PATH !!`,
  'José Ñandú, 漢字 ✓', 'EOF', 'PROMPT_RANDOM', "SESSION_ID 'BRANCH' 'SHA' /path/to/project", '  indented, then a blank line:', '', ...MARKS.map(q => ` ${q}@ ; New-Item PWNED`), 'end'].join('\n');
// A valid branch name that a shell would run, unless it is in single quotes.
const HOSTILE = 'release-$(touch${IFS}PWNED)`touch${IFS}PWNED`';
const SID = '0a0a0a0a-1111-7222-8333-444455556666';

function gitBash() {
  const root = path.resolve(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), '..', '..', '..');
  return [path.join(root, 'bin', 'bash.exe'), path.join(root, '..', 'bin', 'bash.exe')].find(f => fs.existsSync(f));
}
const onPath = exe => (process.env.PATH ?? process.env.Path).split(path.delimiter).map(d => path.join(d, exe)).find(f => fs.existsSync(f));
const SHELLS = [
  { name: 'bash', exe: WIN ? gitBash() : onPath('bash') }, { name: 'zsh', exe: WIN ? undefined : onPath('zsh') },
  { name: 'Windows PowerShell', exe: WIN ? onPath('powershell.exe') : undefined, ps: true }, { name: 'PowerShell 7', exe: onPath(WIN ? 'pwsh.exe' : 'pwsh'), ps: true },
].filter(s => s.exe);

// Encode values inside the single quotes already present in each template.
const quotedValue = (value, ps) => ps ? value.replace(/['‘’‚‛]/g, q => q + q) : value.replaceAll("'", "'\\''");

/** A command from the skills, ready to run: its own Bash form, or the skill's PowerShell form with the same Codex part. */
function script({ skill, bash, part }, ps, { dir, prompt = PROMPT, options = '', sha = 'HEAD', branch = 'main' }) {
  // The review skill describes its focused PowerShell form in words: the `codex` skill's form, with `review -`.
  const form = ps ? blocks(SKILLS[part.endsWith(' -') ? 'codex' : skill], 'powershell')[0] : bash;
  let text = form.replace(/codex exec .+?(?= \| )/, () => (options ? part.replace(/-C '[^']+'/, m => `${m} ${options}`) : part));
  const values = { SESSION_ID: SID, BRANCH: branch, SHA: sha };
  text = text.replace(/\/path\/to\/(?:project|repository)|SESSION_ID|BRANCH|SHA/g, key => quotedValue(values[key] ?? dir.replaceAll('\\', '/'), ps));
  if (ps) text = text.replace(/@'\n[^]*?\n'@/, () => `@'\n${prompt}\n'@`);
  else if (part.endsWith(' -')) { // the marker is replaced where the skill says: on the first line and on the last
    const [first] = text.split('\n');
    text = `${first.replace('PROMPT_RANDOM', 'PROMPT_k7Qz2a')}\n${prompt}\nPROMPT_k7Qz2a\n`;
  }
  return text;
}

// Claude Code's PowerShell tool passes text as UTF-8 in both directions. A bare PowerShell does not, so it gets the line
// that the `codex` skill gives for that case.
const UTF8 = '$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)';
test('codex: the PowerShell line for garbled characters is the one these tests use', () => check(SKILLS.codex.includes(`\`${UTF8}\``), 'it differs'));

function start(shell, text, env, cwd) {
  const file = path.join(folder('script'), 'run.sh');
  fs.writeFileSync(file, text);
  // PowerShell gets the text encoded, so no file encoding is involved.
  const args = shell.ps ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(`${UTF8}\n${text}`, 'utf16le').toString('base64')] : [file];
  const child = spawn(shell.exe, args, { env, cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const result = { out: '', err: '', firstLine: null };
  const chunks = [];
  child.stdout.on('data', d => { chunks.push(d); if (!result.firstLine && Buffer.concat(chunks).includes('thread.started')) result.firstLine = Date.now(); });
  child.stderr.on('data', d => { result.err += d; });
  return new Promise(res => child.on('close', code => res({ ...result, code, out: Buffer.concat(chunks).toString('utf8').replace(/\r\n/g, '\n'), end: Date.now() })));
}
const temps = dir => ({ TMPDIR: dir.replaceAll('\\', '/'), TEMP: dir, TMP: dir });
const clean = text => text.replace(/\r\n/g, '\n').replace(/\n+$/, '');
const eventsIn = out => out.split('\n').filter(l => l.startsWith('{')).map(l => JSON.parse(l));

async function run(shell, command, scenario, opts = {}) {
  const repo = makeRepo({ 'calc.py': 'def add(a, b):\n    return a - b\n' }, 'my project (é)');
  const codex = fakeCodex(scenario), temp = folder('temp');
  const text = script(command, shell.ps, { dir: repo.dir, sha: repo.git('rev-parse', 'HEAD'), ...opts });
  const result = await start(shell, text, envWith(opts.path ?? codex.dir, temps(temp), { only: Boolean(opts.path) }), repo.dir);
  check(!fs.existsSync(path.join(repo.dir, 'PWNED')), 'text from the prompt ran as a command');
  same(repo.git('status', '--short'), '', 'the project changed');
  // PowerShell and .NET keep some files of their own there.
  same(fs.readdirSync(temp).filter(f => !/^(__PSScriptPolicyTest|CoreFxPipe_|clr-debug-pipe|dotnet-diagnostic)/.test(f)), [], 'a temporary file was left behind');
  check(!result.out.includes('HIDDEN-OUTPUT'), 'the output of commands Codex ran got through the filter');
  return { ...result, repo, calls: codex.runs(), events: eventsIn(result.out), all: `${result.out}\n${result.err}` };
}

test('the skills cover asking, changing, continuing, branching and four kinds of review', () => same(commands.map(c => c.part.replace(/ -C '[^']+'/, '')), [
  'codex exec --json -s read-only -', 'codex exec --json -s workspace-write -', "codex exec --json -s read-only resume 'SESSION_ID' -", "codex exec --json -s read-only fork 'SESSION_ID' -",
  'codex exec --json -s read-only review --uncommitted', "codex exec --json -s read-only review --base 'BRANCH'", "codex exec --json -s read-only review --commit 'SHA'", 'codex exec --json -s read-only review -',
], 'commands found'));

test('the skills use only the expected Git checks', () => same(gitCommands, [
  'git status --short --branch --untracked-files=all', 'git diff --stat HEAD --', "git diff HEAD -- ':(literal)FILE'", "git diff --name-status 'BRANCH...HEAD' --", "git show --format= --name-status --first-parent 'SHA' --", 'git branch --all',
], 'Git commands found'));

for (const shell of SHELLS) {
  test(`${shell.name}: the Git checks list the right files`, async () => {
    const repo = makeRepo({ 'calc.py': 'x = 1\n', 'staged.py': 'a = 1\n' });
    const commit = (...names) => { repo.write(Object.fromEntries(names.map(n => [n, 'y = 1\n']))); repo.git('add', '-A'); repo.git('commit', '-qm', names.join()); return repo.git('rev-parse', 'HEAD'); };
    repo.git('branch', HOSTILE); repo.git('switch', '-qc', 'feature');
    const plain = commit('in_commit.py');
    repo.git('switch', '-qc', 'side'); commit('in_merge.py'); repo.git('switch', '-q', 'feature'); commit('on_branch.py'); repo.git('merge', '-q', '--no-ff', '-m', 'Merge', 'side');
    repo.write({ 'staged.py': 'a = 2\n' }); repo.git('add', 'staged.py');
    repo.write({ 'calc.py': 'x = 2\n', 'new folder/.env': 'A=1\n' });
    const [status, stat, diff, branch, show, list] = gitCommands.map(c => c.replace('FILE', 'staged.py').replace('BRANCH', () => HOSTILE));
    const text = [status, stat, diff, branch, show.replace('SHA', repo.git('rev-parse', 'HEAD')), show.replace('SHA', plain), list].map((c, i) => `echo "== ${i}"\n${c}\n`).join('');
    const r = await start(shell, text, envWith(folder('none'), { GIT_PAGER: 'cat' }), repo.dir);
    const files = r.out.split(/^== \d\n/m).slice(1).map(part => ['calc.py', 'staged.py', 'new folder/.env', 'in_commit.py', 'in_merge.py', 'on_branch.py'].filter(f => part.includes(f)));
    same(files, [['calc.py', 'staged.py', 'new folder/.env'], ['calc.py', 'staged.py'], ['staged.py'], ['in_commit.py', 'in_merge.py', 'on_branch.py'], ['in_merge.py'], ['in_commit.py'], []], `files listed; output:\n${r.out}\n${r.err}`);
    check(r.out.includes(HOSTILE), `the branches are not listed:\n${r.out}`);
    check(!fs.existsSync(path.join(repo.dir, 'PWNED')), 'the branch name ran as a command');
  });

  test(`${shell.name}: branch and commit review checks keep both names of a renamed file`, async () => {
    const repo = makeRepo({ 'credentials.json': '{}\n' });
    repo.git('switch', '-qc', 'feature');
    repo.git('mv', 'credentials.json', 'notes.txt');
    repo.git('commit', '-qm', 'Rename');
    const [, , , branch, show] = gitCommands;
    for (const cmd of [branch.replace('BRANCH', 'main'), show.replace('SHA', 'HEAD')]) {
      const r = await start(shell, cmd + '\n', envWith(folder('none'), { GIT_PAGER: 'cat' }), repo.dir);
      same(['credentials.json', 'notes.txt'].filter(f => r.out.includes(f)).length, 2, `${cmd}: ${r.out} ${r.err}`);
    }
  });

  test(`${shell.name}: a file name containing brackets never selects a sibling`, async () => {
    const repo = makeRepo({ '[x].py': 'old\n', 'x.py': 'other\n' });
    repo.write({ '[x].py': 'wanted\n', 'x.py': 'unrelated\n' });
    const r = await start(shell, gitCommands[2].replace('FILE', '[x].py') + '\n', envWith(folder('none')), repo.dir);
    check(r.out.includes('+wanted') && !r.out.includes('unrelated'), `wrong diff: ${r.out} ${r.err}`);
  });

  test(`${shell.name}: status identifies an unborn branch and lists staged and new files without HEAD`, async () => {
    const dir = folder('fresh');
    execFileSync('git', ['init', '-q', '-b', 'main', dir]);
    for (const file of ['staged.py', 'new.py']) fs.writeFileSync(path.join(dir, file), 'x = 1\n');
    execFileSync('git', ['-C', dir, '-c', 'core.autocrlf=false', 'add', 'staged.py']);
    const r = await start(shell, gitCommands[0] + '\n', envWith(folder('none'), { LC_ALL: 'C' }), dir);
    same(r.out.trim().split('\n'), ['## No commits yet on main', 'A  staged.py', '?? new.py'], r.err);
    check(SKILLS.codex.includes('skip both HEAD diffs'), 'missing guidance for a new repository');
  });

  if (shell.ps) test(`${shell.name}: those marks, and no similar ones, end a prompt early, and a space in front prevents it`, async () => {
    const r = await start(shell, `foreach ($mark in ${[...MARKS, '\u2032', '\u00B4', '\uFF07', '`', '"'].map(q => q.charCodeAt(0))}) { foreach ($space in '', ' ') {
      $tokens = $errors = $null
      $null = [System.Management.Automation.Language.Parser]::ParseInput("@'\`nfirst\`n$space$([char]$mark)@ ; AFTER\`n'@", [ref]$tokens, [ref]$errors)
      if ($tokens | Where-Object { $_.Text -eq 'AFTER' }) { "$mark$space|" }
    } }`, envWith(folder('none')), ROOT);
    same(r.out.trim().split('\n'), MARKS.map(q => `${q.charCodeAt(0)}|`), `marks that end it; output:\n${r.err}`);
  });

  for (const command of commands) {
    test(`${shell.name}: ${command.part.replace(/^codex exec --json | -C '[^']+'/g, '')}`, async () => {
      const r = await run(shell, command, { reply: 'Yes: José said "✓"\nSecond line' });
      same(r.calls.length, 1, `one Codex call expected; output:\n${r.all}`);
      const [c] = r.calls;
      const argv = command.part.slice('codex '.length).replace(/'[^']*path\/to[^']*'/, 'DIR').replace("'SESSION_ID'", SID).replace("'BRANCH'", 'main').replace("'SHA'", r.repo.git('rev-parse', 'HEAD')).split(' ');
      same(c.argv.map(a => (path.resolve(a) === path.resolve(r.repo.dir) ? 'DIR' : a)), argv, 'arguments');
      same(clean(c.stdin), command.part.endsWith(' -') ? PROMPT : '', 'the prompt did not arrive intact');
      same(r.events.map(e => e.item?.type ?? e.type), ['thread.started', 'turn.started', 'agent_message', 'agent_message', 'turn.completed'], `lines shown; output:\n${r.all}`);
      same(r.events[0].thread_id, c.command === 'resume' ? SID : '0a1b2c3d-1111-7222-8333-444455556666', 'session id');
      same(r.events[3].item.text, 'Yes: José said "✓"\nSecond line', 'the answer did not arrive intact');
      same(r.code, 0, 'exit code');
    });
  }
  const [ask, change, resume, , , branchReview] = commands;

  test(`${shell.name}: model and reasoning options work before resume`, async () => {
    const { calls: [c] } = await run(shell, resume, {}, { options: "-m 'gpt-6.3-astra' -c 'model_reasoning_effort=high'" });
    same([c?.opts['-m'], c?.configs, c?.command], ['gpt-6.3-astra', ['model_reasoning_effort=high'], 'resume'], 'options');
  });

  test(`${shell.name}: embedded quotes and shell syntax in a branch arrive intact`, async () => {
    const branch = `O'Reilly-‘a’‚b‛-${HOSTILE}`;
    const { calls: [c] } = await run(shell, branchReview, {}, { branch });
    same(c?.opts['--base'], branch, 'branch');
  });

  test(`${shell.name}: a failed run shows why, and never turn.completed`, async () => {
    const r = await run(shell, ask, { error: "You've hit your usage limit. Try again in 3 hours 2 minutes." });
    same(r.events.map(e => e.item?.type ?? e.type), ['thread.started', 'turn.started', 'agent_message', 'error', 'turn.failed'], 'lines shown');
    check(/usage limit/.test(r.events.at(-1).error.message), 'the reason is missing');
  });

  test(`${shell.name}: a run that is cut off shows no end, and data that looks like one is dropped`, async () => {
    const r = await run(shell, ask, { dies: true });
    same(r.events.map(e => e.item?.type ?? e.type), ['thread.started', 'turn.started', 'agent_message'], 'lines shown');
  });

  test(`${shell.name}: a change that failed is marked, and an error after the end still shows`, async () => {
    const r = await run(shell, change, { failedEdits: ['calc.py'], failsAfter: 'Error: shutdown failed' });
    same(r.events.map(e => e.item?.status ?? e.item?.type ?? e.type), ['thread.started', 'turn.started', 'agent_message', 'failed', 'agent_message', 'turn.completed'], 'lines shown');
    check(/shutdown failed/.test(r.err), `the error is missing:\n${r.all}`);
  });

  test(`${shell.name}: not signed in, and not installed, both say so`, async () => {
    const out = await run(shell, ask, { signedOut: true });
    check(/Not logged in/.test(out.all) && !out.events.length, `signed out:\n${out.all}`);
    let bin;
    if (shell.ps) bin = WIN ? path.join(process.env.SystemRoot, 'System32') : path.dirname(shell.exe);
    else if (WIN) bin = path.join(path.dirname(gitBash()), '..', 'usr', 'bin');
    else { bin = folder('tools'); fs.symlinkSync(onPath('grep'), path.join(bin, 'grep')); }
    const none = await run(shell, ask, {}, { path: bin });
    check(/command not found|not recognized/.test(none.all) && !none.events.length, `not installed:\n${none.all}`);
  });

  test(`${shell.name}: the session id appears long before a slow run ends`, async () => {
    const r = await run(shell, ask, { delayMs: 6000 });
    // Held back, it comes about one second before the end. The limit leaves room on both sides for a slow computer.
    check(r.firstLine && r.end - r.firstLine > 3000, `it came ${r.end - r.firstLine} ms before the end`);
  });
}

// ---------------------------------------------------------------- run
const started = Date.now();
const results = await pool(tests, 8, async t => { try { await t.fn(); return null; } catch (e) { return e; } });
results.forEach((e, i) => console.log(e ? `FAIL  ${tests[i].name}\n      ${e.message}` : `PASS  ${tests[i].name}`));
const failed = results.filter(Boolean).length;
console.log(`\nShells tested: ${SHELLS.map(s => s.name).join(', ')}. ${tests.length - failed} of ${tests.length} passed in ${((Date.now() - started) / 1000).toFixed(0)} s.`);
process.exitCode = failed ? 1 : 0;
