# PromptPong privacy policy

Last updated: December 18, 2026.

PromptPong is a Claude Code plugin made of two Markdown skills. Its developer runs no servers for it, and receives no
prompts, files, credentials or usage data from it.

## What happens when you use it

- When you ask for Codex, Claude Code runs the Codex CLI installed on your computer, under your account.
- Codex receives the prompt Claude writes for it, and reads project files, changes and command output as it works.
  Continuing or forking a Codex session also gives Codex that earlier session.
- Codex sends this to the model provider set in your Codex settings (OpenAI by default) and to any integrations
  you enabled in Codex, which handle it under their own terms. OpenAI's privacy policy:
  https://openai.com/policies/privacy-policy/
- Codex's messages, warnings and errors, the list of files it edited, and the Git output Claude checks can become
  part of your Claude Code conversation, which Anthropic handles under its own terms. Anthropic's privacy policy:
  https://www.anthropic.com/legal/privacy
- The skills tell Claude to send Codex only what the task needs, and never secrets or Claude's own conversation
  history, memory or files you gave Claude. They also filter what comes back. These are instructions and a filter, not a
  guarantee: Codex can read the files in your project, and its messages can quote them. Use PromptPong only with projects
  that you may share with both providers.

## What is stored, and where

- PromptPong stores nothing of its own.
- Codex keeps its own session records on your computer, under its own settings. They can include the prompt, the files
  and command output Codex read, and its answers.
- Claude Code keeps its own conversation records, as it does for everything you do in it.
- Files and prompts can contain personal data. Your providers' policies, account settings and any organization
  controls determine how long each provider keeps the data it receives. PromptPong sets no separate retention period.

## Contact

Questions about this policy or the plugin: open an issue at https://github.com/joriegac/promptpong/issues. Do not
post credentials, private code or logs there. Report security problems privately at
https://github.com/joriegac/promptpong/security/advisories/new.
