// Shared by the directory edition's tests: temporary folders, scratch Git repositories and a stand-in Codex on the PATH.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const PLUGIN = process.env.PROMPTPONG_PLUGIN || path.join(ROOT, 'directory', 'promptpong');
export const WIN = process.platform === 'win32';

// Everything the tests create lives in this one folder, which is removed when they end (KEEP=1 keeps it).
export const tmp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'pp-test-'));
process.on('exit', () => { if (!process.env.KEEP) try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* still in use */ } });

let count = 0;
export function folder(name) {
  const dir = path.join(tmp, `${++count}`, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** A folder holding a stand-in `codex`, installed the way npm installs the real one, with the given scenario. */
export function fakeCodex(scenario = {}) {
  const dir = folder('bin');
  fs.copyFileSync(path.join(ROOT, 'test', 'fake-codex.mjs'), path.join(dir, 'fake-codex.mjs'));
  fs.writeFileSync(path.join(dir, 'scenario.json'), JSON.stringify(scenario));
  fs.writeFileSync(path.join(dir, 'codex'), '#!/bin/sh\nexec node "$(dirname "$0")/fake-codex.mjs" "$@"\n', { mode: 0o755 });
  if (WIN) {
    fs.writeFileSync(path.join(dir, 'codex.cmd'), '@node "%~dp0fake-codex.mjs" %*\r\n');
    fs.writeFileSync(path.join(dir, 'codex.ps1'), [
      '$here = Split-Path $MyInvocation.MyCommand.Definition -Parent',
      'if ($MyInvocation.ExpectingInput) { $input | & node "$here/fake-codex.mjs" $args } else { & node "$here/fake-codex.mjs" $args }',
      'exit $LASTEXITCODE', ''].join('\r\n'));
  }
  const calls = () => {
    try { return fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)); } catch { return []; }
  };
  return { dir, calls, runs: () => calls().filter(c => c.argv[0] === 'exec') };
}

const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
  '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** A scratch repository on `main` with the files committed. */
export function makeRepo(files, name = 'project') {
  const dir = folder(name);
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, files);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'Initial version');
  return { dir, git: (...args) => git(dir, ...args), write: more => write(dir, more), read: f => fs.readFileSync(path.join(dir, f), 'utf8') };
}
function write(dir, files) {
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text); }
}

/** The current environment with `first` (or, with only: true, nothing else) on the PATH. */
export function envWith(first, extra = {}, { only = false } = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
  env.PATH = only ? first : [first, process.env.PATH].join(path.delimiter);
  return { ...env, ...extra };
}

/** The PATH without any folder that holds a Codex, to test a computer that does not have it. */
export const pathWithoutCodex = () => (process.env.PATH ?? process.env.Path).split(path.delimiter)
  .filter(d => !['codex', 'codex.cmd', 'codex.ps1', 'codex.exe'].some(f => fs.existsSync(path.join(d, f)))).join(path.delimiter);

/** Runs fn over the items, at most `size` at a time, keeping their order. */
export async function pool(items, size, fn) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; results[i] = await fn(items[i], i); }
  }));
  return results;
}
