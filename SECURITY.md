# Security

Please report security problems privately, not in a public issue:
https://github.com/joriegac/promptpong/security/advisories/new

Say which edition you use (the full edition in this folder, or the directory edition in `directory/promptpong`), its
version, your Claude Code and Codex CLI versions, and how to reproduce the problem. Please leave out real credentials
and private code.

Fixes go into the latest version. There is no bug bounty.

## What to expect from PromptPong

- It runs the Codex CLI and Claude Code that you installed and signed in to, as you. It has no servers of its own on the
  internet and collects nothing.
- The directory edition asks for Codex's read-only sandbox unless you ask for changes, and never uses Codex's options
  that skip its sandbox or approvals.
- The full edition uses the permission modes described in its [README](README.md), which differ for each direction.
- Neither edition is a security boundary. The limits are enforced by Codex's sandbox and by Claude Code's permission
  settings.
