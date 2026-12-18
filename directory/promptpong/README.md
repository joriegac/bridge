# PromptPong

![PromptPong icon](.claude-plugin/icon.png)

PromptPong lets Claude Code work with the Codex CLI, OpenAI's coding agent, on your own computer. Ask Codex a
question, hand it a task, get a read-only review of your changes, or continue an earlier Codex session. Claude checks
what comes back and reports it to you.

This edition is Markdown only: two skills that teach Claude how to run your installed Codex CLI. It contains no
program, server or hook, and keeps no data of its own. Claude Code runs the commands under your usual permission
settings.

PromptPong is an independent plugin, not a product of OpenAI or Anthropic.

## Example

From a real session, shortened:

> **You:** Get a Codex review of my uncommitted changes.
>
> **Claude:** The Codex review finished and found one problem. I checked it against the code, and it's correct.
>
> **[P1] `cart.py:8`: the coupon percentage isn't converted to a fraction.** `apply_coupon` passes `percent` straight to
> `total`, which expects a fraction. `apply_coupon([100], 20)` returns `-1900`; it should give `80`.
>
> I haven't changed anything. I can apply the one-line fix, or hand it to Codex. Which would you like?
>
> **You:** OK, have Codex make that fix.
>
> **Claude:** Codex made the fix. `git status` still lists only `cart.py` as modified, and line 8 now reads
> `return total(prices, discount=percent / 100)`. I didn't run the code myself.

## Install

- **From the Claude directory**, once listed, open `/plugin directory` in Claude Code 2.1.287 or later.
  Search for PromptPong and install it.
- **From source**, clone [the GitHub repository](https://github.com/joriegac/promptpong). From your project,
  run `claude --plugin-dir "/absolute/path/to/promptpong/directory/promptpong"`, using the full path to that
  subfolder in your clone. The marketplace at the repository root installs the separate full edition.

Enable only one edition of PromptPong at a time (see "Other editions" below).

## What you can ask

- "Ask Codex whether this migration is safe."
- "Have Codex add tests for the parser."
- "Continue the Codex session and ask it to handle the edge case."
- "Get a Codex review of my uncommitted changes."
- "Have Codex review this branch against main, with a focus on security."

Claude gives you the Codex session id with each answer. Use it to continue that session in a later conversation.

You can also start the skills directly with `/promptpong:codex` and `/promptpong:codex-review`. Claude uses them
only when you ask for Codex.

## Requirements

- Claude Code on your own computer, with a shell it can use (Bash or zsh, or PowerShell on Windows). The skills need
  your local shell and Codex CLI, so they do nothing useful where Claude has neither, such as Claude.ai chat.
- The Codex CLI, installed and signed in. Follow OpenAI's instructions at https://github.com/openai/codex. PromptPong
  was tested with Codex CLI 0.178.0. Older versions may lack some commands: 0.140.0, for example, cannot branch a
  session.

## Try it in a sample project

In a disposable Git project with at least one commit, create an untracked file named `calc.py` with this example.

```python
def add(a, b):
    return a - b
```

Open Claude Code in that repository with this edition enabled. Use your own signed-in Codex CLI.
PromptPong has no separate account. Each request uses your Codex allowance.

1. Ask “Have Codex review my uncommitted changes.” Check that it identifies the subtraction and leaves the file alone.
2. Ask “Continue that Codex session and explain what add(3, 2) returns.” Expect 1 instead of 5 and the same session ID.
3. Ask “Have Codex fix add in calc.py.” Inspect the change to `return a + b` and check that no other files changed.

## What it runs and what it sends

- **Commands.** Claude runs one `codex exec` command per request (with `resume`, `fork` or `review` when needed), as
  you, in the project folder you are working in. The skills use a fixed set of commands: the only options you can add
  are a model, a reasoning level and, once you confirm it, work outside Git. Before a review and around edits, Claude
  also runs read-only Git commands: `git status`, `git diff`, `git show` and `git branch --all`.
- **Output.** Claude filters Codex's progress, so that the conversation gets the session id, Codex's messages, the files
  it edited, and warnings or errors. The filter saves space; it is not a privacy guarantee. Codex's own messages can
  quote anything it read.
- **Sandbox.** The skills ask for Codex's read-only sandbox on every call, including follow-ups and reviews, and for
  workspace-write only when you ask Codex to change files. What those modes allow in practice (extra writable
  folders, approvals, integrations) depends on your Codex settings. The skills never use Codex's options that skip
  its sandbox or approvals, and never change your Codex settings.
- **Reviews.** A review of uncommitted changes includes new files. A review of a branch includes your uncommitted
  changes too, because Codex compares your files as they are now. Claude lists the files first, and asks you before it
  goes on if one looks like it holds secrets. It goes by file names, so it cannot notice a secret inside an ordinary file.
- **Data.** Codex receives the prompt Claude writes for it, and reads project files, changes and command output as
  it works; continuing a session also gives it that earlier session. Codex sends this to the model provider set in
  your Codex settings (OpenAI by default), under that provider's terms. The skills tell Claude to send only what the
  task needs, and never your secrets or Claude's own conversation history, memory or files you gave Claude.
- **Storage.** PromptPong keeps no data of its own. Codex and Claude Code can retain their own session records
  according to their settings and provider policies.
- **Usage.** Every run uses your Codex allowance. Claude asks before it retries a failed run.

See [PRIVACY.md](PRIVACY.md) for the privacy policy.

## Permissions

In Claude Code's default permission mode, you approve each Codex command before it runs, normally one per request. Your
own or your organization's settings can change that. Before you approve a command, check its folder (`-C`), its sandbox
(`-s`) and its task. If Claude Code says that it can't check part of a command, read that part yourself. Every command
ends with the same filter (`grep`, or `Select-String` in PowerShell).

Avoid allow rules for Codex commands: a prefix rule such as `Bash(codex exec --json -s read-only:*)` also matches
options added after it, including ones that turn Codex's sandbox off.

These skills are instructions that Claude follows, not a security boundary. Codex's sandbox and Claude Code's
permission settings are what enforce limits, so keep secrets out of projects you share with either agent.

## Troubleshooting

- **"codex: command not found"**: install the Codex CLI (link above), then open a new terminal.
- **Sign-in errors**: run `codex login` in a terminal.
- **Usage limit**: wait for the reset time Codex gives, or check your plan. Claude does not retry on its own.
- **"model is not supported"**: that model is not available to your account. Leave the model out to use your default.
- **"unexpected argument"**: your Codex CLI is probably older than this plugin expects. Update it.
- **"Not inside a trusted directory"**: Codex runs only inside Git repositories unless told otherwise. Claude asks
  you before it adds `--skip-git-repo-check`.
- **Codex refuses an action that needs approval**: non-interactive Codex runs cannot ask for approval. Claude
  reports what was refused; it never retries with weaker protections.

## Help and security

- Questions and bugs: https://github.com/joriegac/promptpong/issues. Do not post credentials, private code or logs.
- Security problems: report them privately at https://github.com/joriegac/promptpong/security/advisories/new.

## Other editions

The GitHub repository also has a separate edition with a local MCP server, which adds a job queue, session labels,
automatic change reports and the reverse direction (Codex calling Claude). It is distributed from GitHub, not
through this directory, and uses the same plugin name, so install one edition or the other.

## License

MIT. See [LICENSE](LICENSE).
