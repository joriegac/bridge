# PromptPong

![PromptPong icon](assets/icons/promptpong-512.png)

One plugin for both directions between Claude Code and the Codex CLI on this computer. The same folder installs in
both: Claude Code reads `.claude-plugin/` and gets the Codex half, Codex reads `.codex-plugin/` and gets the Claude half.

- **In Claude Code** it adds the server `codex`: ask Codex questions, hand it tasks in the background, get a read-only
  review of your changes, and continue earlier conversations by label. Tools: `codex`, `codex_job`, `codex_review`,
  `codex_sessions`, `codex_history`, `codex_status`.
- **In Codex** it adds the server `claude`, with the same six tools named after Claude. Because a Codex plugin is
  started inside its own folder, a new conversation there must be given the project folder (`cwd`).

PromptPong is an independent plugin, not a product of Anthropic or OpenAI. The two agents hand work back and forth,
like a rally.

## Install

Claude Code (2.1.292 or later installs in one step; inside a session, type `/plugin install promptpong --marketplace joriegac/promptpong`):

    claude plugin install promptpong --marketplace joriegac/promptpong

or, on any supported version:

    claude plugin marketplace add joriegac/promptpong
    claude plugin install promptpong@promptpong

Codex:

    codex plugin marketplace add joriegac/promptpong
    codex plugin add promptpong@promptpong

From a local copy, use the folder's path in place of `joriegac/promptpong`.

## Requirements

- Node 18 or later (`node` on your PATH). The server has no dependencies.
- The Codex CLI and Claude Code, installed and signed in. Each side looks for the other's command on your PATH, then
  in `~/.local/bin`, `/usr/local/bin` and `/opt/homebrew/bin` (on Windows: the npm folder and `~/.local/bin`,
  including npm `.cmd` shims). Start with `codex_status` or `claude_status` if a call fails.
- Claude Code 2.1.271 or later: earlier versions cannot load the plugin (its History option needs a newer manifest
  format). Read-only reviews by Claude (`claude_review`, from Codex) also need a Claude Code version with
  `--restricted`; on older versions the review is refused rather than run without isolation.

## Settings

In Claude Code the plugin asks for one option, **History access** (`bridge`, `local` or `off`, see below). Everything
else is read from environment variables. Claude Code passes its own environment to the plugin's server; Codex starts
it with a cleared environment and passes on only the variables listed in `.codex-plugin/plugin.json` (all of these):

| Variable | Default | Effect |
|---|---|---|
| `CODEX_BIN`, `CLAUDE_BIN` | found on PATH | Full path to the peer CLI. |
| `CLAUDE_BRIDGE_MODEL` | `opus` | Claude model for runs started from Codex. |
| `CLAUDE_BRIDGE_CODEX_MODEL` | Codex's own default | Codex model for runs started from Claude Code. |
| `CLAUDE_BRIDGE_HISTORY` | `bridge` | In Claude Code, set this with the plugin's **History access** option instead (typed as `bridge`, `local` or `off`; any other value counts as `bridge`). `bridge`: read only conversations PromptPong ran. `local`: also other local conversations, when a request names the project folder. `off`: no history reads, and no copy of prompts or answers is saved (one saved earlier is dropped at the next run of that conversation). |
| `CLAUDE_BRIDGE_MAX_PARALLEL` | `3` | Runs at the same time; the rest queue. |
| `CLAUDE_BRIDGE_SYNC_WAIT_SEC` | `1500` | How long a call waits before the run continues in the background. |
| `CLAUDE_BRIDGE_JOB_TIMEOUT_SEC` | `7200` | Hard limit for one run. |
| `CLAUDE_BRIDGE_MAX_DEPTH` | `2` | How many times the two agents may call each other in a chain. |
| `CLAUDE_BRIDGE_ALLOW_BYPASS` | off | `1` offers the peer's no-permission-checks mode (`bypassPermissions` / `danger-full-access`). |
| `CLAUDE_BRIDGE_EXTRA_PATH` | none | More folders to search for the peer CLI, separated by `;` on Windows and `:` elsewhere. |
| `CLAUDE_BRIDGE_STATE_DIR` | `~/.claude/codex-bridge` or `~/.codex/claude-bridge` | Where the list of remembered conversations is kept. |
| `CLAUDE_BRIDGE_KEEP_API_KEY` | off | `1` passes `ANTHROPIC_API_KEY` to Claude; by default it is removed so runs use your Claude plan. |

The settings and folders keep their original `CLAUDE_BRIDGE_*` / `claude-bridge` names (from the plugin's earlier
names, Bridge and Covalent), so existing configuration and remembered conversations carry over. A plugin option chosen under an earlier plugin name must be chosen again.

## Security and privacy

- **Nothing leaves the computer except through the two CLIs.** PromptPong starts the peer CLI as you, in the folder a
  request names, and returns its answer. It makes no network calls of its own.
- **The peer acts with your permissions.** It inherits the environment of the app that started PromptPong (including
  any credentials set there) and can work in any folder a request names; PromptPong does not enforce the calling app's
  workspace limits. Codex runs default to its read-only sandbox; `workspace-write` lets it edit. Claude runs default to
  its `default` mode, where anything that would need approval is refused unless the caller lists it in
  `allowed_tools` (listing `Write` or `Edit` lets it edit); `acceptEdits` lets it edit freely. The no-permission-checks
  modes are offered only with `CLAUDE_BRIDGE_ALLOW_BYPASS=1`. A run started read-only can only start read-only runs in
  the other direction.
- **Reviews are read-only.** Codex reviews run in its read-only sandbox. Claude reviews run restricted: no project,
  local or user settings (so no repository hooks), no MCP servers, and only file reading, search and a fixed list of
  `git` commands that only read. Those are prefix rules: a repository whose local git configuration (which a clone
  does not copy) sets up an external diff program could still have it run.
- **History.** PromptPong keeps a short list of the conversations it ran (label, folder, and a masked preview of the
  last exchange) and can read those transcripts back. Other local conversations can be read, or continued, only with
  the `local` setting and their exact project folder. Transcripts are treated as untrusted data, likely secrets are masked, and
  excerpts are sent to the other agent only when a request attaches them explicitly.

## Icons

Original artwork in `assets/icons/` (SVG sources and PNG renders): one eight-ray spark, four soft terracotta
rays crossed by four crisp black bars, for the two agents in one mark. `promptpong-512.png` is the listing icon (also
`.claude-plugin/icon.png`); `promptpong-32.png`, drawn from `promptpong-small.svg` on a light tile so it reads in
dark themes, is the tool icon in `server/`.

![PromptPong tool icon](assets/icons/promptpong-32.png)

## Testing

    node test/selftest.mjs

It calls no model: both halves are driven against a fake peer CLI.

## Known limitations

Two PromptPong processes saving the conversation list at the same moment can overwrite each other's
latest change. Change tracking compares the run's folder before and after, so edits you make there during a run show
up in its diff.
