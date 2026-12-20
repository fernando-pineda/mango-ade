```text
               ▄███████
        ▄▄▄▄▄ ▀██████▀
     ▄██▀██████▄
   ▄█▀ ▄█████████▄
   ██ ████████████▄
   █  █████████████       mango-tools 0.7.0
   ████████████████       skills, rules and hooks for coding agents
   ███████████████▀       github.com/fernando-pineda/mango-ade
   ██████████████▀
  ▄█████████████
 █████████████▀
 ▀▀███████▀▀
```

# @mango-ade/tools

`mango-tools` installs skills, rules, session prompts, and per-turn reminders for coding agent CLIs in one command. It works independently of the Mango daemon and CLI. Each provider adapter lives in its own folder under `adapters/` and is discovered dynamically.

## Supported Providers

| Provider | CLI | Config & Skills Root | Hooks | Auth Check |
| --- | --- | --- | --- | --- |
| `antigravity` | `agy` | `~/.gemini/config` | `hooks.json` | OAuth/account file or `GEMINI_API_KEY` |
| `claude` | `claude` | `$CLAUDE_CONFIG_DIR` or `~/.claude` | `settings.json` | Credentials file or `ANTHROPIC_API_KEY` / `CLAUDE_CODE_OAUTH_TOKEN` |
| `codex` | `codex` | `$CODEX_HOME` or `~/.codex` | Skills only | `auth.json` or `OPENAI_API_KEY` / `CODEX_API_KEY` |
| `opencode` | `opencode` | `~/.config/opencode` | `plugins/mango-tools/index.ts` | OpenCode auth/config file or `OPENCODE_API_KEY` |
| `cursor` | `cursor-agent` / `agent` | `~/.cursor` | Skills only | Auth file or `CURSOR_API_KEY` / `CURSOR_AUTH_TOKEN` |
| `gemini` | `gemini` | `$GEMINI_CLI_HOME` or `~/.gemini` | `settings.json` | OAuth/account file or `GEMINI_API_KEY` / `GOOGLE_API_KEY` |
| `vibe` | `vibe` | `$VIBE_HOME` or `~/.vibe` | `hooks.toml` | Auth file under `$VIBE_HOME` or `MISTRAL_API_KEY` |

Auth detection checks file presence and environment variable presence only and never reads or exposes secret contents.

## Requirements

- **`bun` 1.3.0 or newer on `PATH` (required)**: `@mango-ade/tools` runs its installer, hooks, and tools on Bun. Invoking via `npx @mango-ade/tools@latest` still requires `bun` on `PATH` (plain `npx` without Bun installed is not supported). Install Bun from [https://bun.sh](https://bun.sh).
- **At least one supported coding agent CLI on `PATH`**: `agy` (Antigravity), `claude` (Claude Code), `codex` (Codex), `opencode` (OpenCode), `cursor-agent` or `agent` (Cursor), `gemini` (Gemini CLI), or `vibe` (Mistral Vibe).
- **Tool-specific binaries** checked automatically during install and `--doctor`:
  - `mango-mem`, `mango-wiki`: `git`
  - `coding-best-practices`: `npx`

On startup, `mango-tools` inspects all prerequisites upfront and reports every missing prerequisite together instead of stopping at the first missing binary.

## Installation

Install [Bun](https://bun.sh) first, then run the interactive installer to choose which tools to install, or pass `--all`, `--tools`, and optionally `--providers`:

```bash
bunx @mango-ade/tools@latest               # interactive picker (recommended)
bunx @mango-ade/tools@latest --all         # install all tools for all detected providers
bunx @mango-ade/tools@latest --all --providers claude,codex
bunx @mango-ade/tools@latest --tools mango-mem,mango-ade
bunx @mango-ade/tools@latest --add mango-wiki   # keep the installed tools and add these
npx @mango-ade/tools@latest --all          # Node shim (still requires bun >= 1.3.0 on PATH)
```

The Mango `install.sh` installs this package from the release's `mango-tools.tgz` with `--add mango-mem,mango-wiki,mango-orchestration`, so a fresh Mango install has the three CLIs on `PATH` and the worker rules in every detected provider.

Every Mango update (the macOS app's Install and relaunch, the daemon's in-client update and `mango update`) reinstalls an installed mango-tools from the same release's `mango-tools.tgz` with `bun` (checked against the release's SHA-256; `mango update` checks it when the release publishes `SHA256SUMS.txt`), keeping the selected tools, their on/off state, providers and saved memories, and refreshes `~/.claude/skills/mango/SKILL.md` when it exists. A missing `bun` or archive or a checksum mismatch leaves the installed tools as they were and never blocks the update itself.

From a local checkout of `mango-ade`, `tools/setup.sh` accepts the same arguments:

```bash
./tools/setup.sh --all
```

> Bun is required on `PATH` even when invoking via `npx`. Always pin `@latest` with `npx` or `bunx` so an older cached version is not reused.

The installer copies the selected tools to `~/.config/mango-tools/`, registers harness hooks and skills, runs self-tests for `mango-mem` and `mango-wiki`, and writes launchers to `~/.local/bin/mango-tools` (plus `~/.local/bin/mango-mem` and `~/.local/bin/mango-wiki` when those tools are selected), falling back to `~/.bun/bin` if needed.

## Screenshots

### Installer banner and `mango-tools --doctor`

![mango-tools ASCII banner and doctor checks](docs/installer-doctor.png)

### Path-scoped markdown memories with `mango-mem`

![mango-mem set, ls, for, and search CLI output](docs/mango-mem-cli.png)

## Included Tools

| Tool | What it installs |
| --- | --- |
| `mango-mem` | Per-project and global markdown memories outside the repository, with `paths:` glob scoping, nested IDs, and the `mango-mem` CLI. Installs skill, session rule, and turn reminder. At session start, hookable providers inject the brief of memories relevant to the working directory. |
| `mango-wiki` | Per-project wiki pages outside the repository (`~/.config/mango-tools/wiki/<project>/`), with optional `paths:` scoping, an `INDEX.md` page listed first in `--brief`, non-git ancestor buckets (up to `$HOME`), the `mango-wiki` CLI, and `migrate --from <dir>` to import a legacy wiki directory. Installs skill and session brief. |
| `mango-ade` | The `mango` skill (`skill/mango/SKILL.md`) for driving Mango sessions, messages, displays, and secrets. Installs skill only. |
| `de-slop-communication` | Direct, verified writing rules for replies and user-facing messages. Installs skill, session rule, and turn reminder. |
| `coding-best-practices` | Coding rules, stack best-practice skill discovery via `npx skills`, and a per-project review pack. Installs skill, session rule, and turn reminder. |
| `mango-orchestration` | Task triage with a single-session worktree worker model per complexity level and workspace hygiene rules. Installs session rule and turn reminder; each task gets one worker session that owns recon, plan, code, one review of the full diff, checks and the PR, with native subagents only as optional helpers and a short reason behind each rule; worker sessions (`MANGO_ROLE`, `MANGO_PARENT` or a bot's `MANGO_BOT`) are told to look up `mango-mem` and `mango-wiki` before a task and to save decisions, corrections, lessons and E2E outcomes before reporting; on `claude` and `vibe` workers it also drains `mango inbox` after each tool call (PostToolUse/post_tool `additionalContext`), so `mango send <session> "..."` reaches a busy worker. Built-in model tables live in `mango-orchestration/providers/<harness>.json` (Claude 5.5 family for `claude` and `opencode`); workers go to the best provider available on the machine, and a user roster in `~/.config/mango-tools/orchestration.json` replaces them entirely (see [Orchestration roster](#orchestration-roster)). |

## CLI Reference

### Managing `@mango-ade/tools`

```bash
mango-tools --doctor                    # check bun, harness, required binaries, launchers, hooks, skills, mango daemon
mango-tools --update                    # install the newest npm version with your current tool selection
mango-tools --off                       # pause rules and gates for every tool (measurements keep running)
mango-tools --off mango-mem             # pause rules and gates for one tool
mango-tools --on [tool]                 # resume all tools or one tool
mango-tools --stats                     # show turns and tool calls per turn by active tool set
mango-tools --uninstall mango-mem       # remove one tool (saved data stays in ~/.config/mango-tools)
mango-tools --uninstall                 # remove all tools, hooks, and launchers (keeps memories, review packs and orchestration.json)
mango-tools --uninstall --purge         # remove everything including memories, cache, and stats
mango-tools --help                      # print full usage
```

### Orchestration roster

Without a user roster, the coordinator session keeps its own harness for triage and sends workers to the best provider available in Mango on this machine. A provider is available when its CLI is on `PATH` and `~/.config/mango/providers.toml` (`$XDG_CONFIG_HOME/mango/providers.toml`) does not set `enabled = false` for it; a malformed `providers.toml` is ignored, as the Mango daemon does. The first available provider in the order `claude`, `codex`, `opencode`, `antigravity`, `gemini`, `cursor`, `vibe` supplies the worker launch line, the model per level and the advisor. With none available, the coordinator's own harness profile is used.

To use your own roster, write `~/.config/mango-tools/orchestration.json` (`$XDG_CONFIG_HOME/mango-tools/orchestration.json`). When the file exists, the built-in provider tables are ignored on every harness (`antigravity`, `claude`, `codex`, ...), for coordinator sessions and for worker sessions (`MANGO_ROLE`, `MANGO_PARENT`, `MANGO_BOT`). Every field is optional:

| Field | Used for |
| --- | --- |
| `levels` | Triage levels in order, each `{ "when", "worker", "reviewer", "subagents" }`. Custom levels such as `Cyber` are allowed; `Low`, `Medium` and `Large` get a default `when`. Coordinators get the full table with the `worker` launch command; workers get each level's `reviewer` and `subagents`. A single entry renders a unified single-worker setup without a `Triage:` line, and worker sessions follow its planner/reviewer flow. Without `levels`, triage uses `Low`, `Medium` and `Large` and no launch table is emitted. |
| `advisor` | Who to consult when a design decision is unclear or after a second failed review (coordinators). |
| `subagent` | Text naming the native subagents workers may use. |
| `rules` | Extra rule lines emitted to coordinators and workers. |

```json
{
  "levels": {
    "Low": { "worker": "mango session new --name <task> --cwd <worktree> -- claude --model claude-sonnet-5-5 --effort medium \"Read your brief at <path> and start.\"", "reviewer": "reviewer (Opus 5.5)" },
    "Large": { "worker": "mango session new --name <task> --cwd <worktree> -- claude --model claude-opus-5-5 --effort medium \"Read your brief at <path> and start.\"", "reviewer": "reviewer (Opus 5.5)", "subagents": "Haiku 5.5 explorers" },
    "Cyber": { "when": "security work at any size", "worker": "mango session new --name <task> --cwd <worktree> -- codex --model gpt-5.4 \"Read your brief at <path> and start.\"" }
  },
  "advisor": "claude-opus-5-5",
  "subagent": "the reviewer and explorers your level names",
  "rules": ["Never launch workers on a provider outside this roster."]
}
```

The installer and `mango-tools --update` never touch this file, `mango-tools --uninstall` keeps it, and only `--uninstall --purge` removes it. `mango-tools --doctor` reports whether it is in use and fails when it is not valid JSON; a session started with an invalid file gets one line naming the error instead of a roster.

### Markdown Memories (`mango-mem` / `mango-tools mem`)

Store durable project decisions, constraints, and references outside the repository as markdown files with YAML frontmatter and optional `paths:` globs. Both `mango-mem` and `mango-tools mem` run the same CLI.

```bash
# Save a path-scoped memory
mango-mem set auth/session-tokens \
  "Refresh tokens rotate on every use and expire after 14 days." \
  -d "Token rotation policy" \
  -t project \
  -p "src/auth/**"

# Save a global memory from stdin
printf "Prefer concise commit subjects.\n" | mango-mem set prefs/commits -g -d "Commit style" -t feedback --stdin

# Load memories that apply to files you are about to touch
mango-mem for src/auth/login.ts
mango-mem for src/auth/login.ts --full
mango-mem for src/auth/login.ts --brief

# List, read, search, remove, and reindex
mango-mem ls
mango-mem ls --type project --scoped
mango-mem get auth/session-tokens
mango-mem search "rotate"
mango-mem search "token.*14" --regex
mango-mem rm auth/session-tokens
mango-mem reindex
mango-mem dir
```

Global flags supported by every `mango-mem` command:

- `--cwd <dir>`: base working directory (defaults to current directory)
- `--project <dir>`: explicit project directory
- `-g`, `--global`: target the global memory store
- `--no-global`: exclude global memories from `ls`, `for`, and `search`
- `--json`: emit machine-readable JSON
- `-h`, `--help`: print command usage

### Wiki Pages (`mango-wiki` / `mango-tools wiki`)

Wiki pages are durable per-project knowledge (lessons, maps, E2E notes) stored outside the repository, keyed by the
repository's main directory — git worktrees share the main repository's bucket. Pages of non-git ancestor folders up
to your home directory (the bucket of `$HOME`, then of each plain parent folder) apply to every project below them.
`INDEX.md` is a regular page listed first in `--brief` output. Both `mango-wiki` and `mango-tools wiki` run the same CLI.

```bash
# Save a path-scoped page from stdin
printf "Run e2e with a fresh daemon on a temp socket.\n" | mango-wiki set e2e -d "E2E notes" -p "e2e/**" --stdin

# Load pages that apply to files you are about to touch
mango-wiki for crates/mango-daemon/src/lib.rs
mango-wiki for crates/mango-daemon/src/lib.rs --brief

# List, read, search, remove
mango-wiki ls
mango-wiki get e2e
mango-wiki search daytona
mango-wiki rm old-note
mango-wiki dir

# One-time migration of a legacy wiki directory (copies, never deletes)
mango-wiki migrate --from /path/to/old-wiki
```

Global flags supported by every `mango-wiki` command:

- `--cwd <dir>`: base working directory (defaults to current directory)
- `--project <dir>`: explicit project directory
- `--json`: emit machine-readable JSON
- `-h`, `--help`: print command usage

At session start, `claude` (SessionStart), `vibe` (`session_start`) and `opencode` (plugin `context` hook) inject the
`--brief` index of relevant memories and wiki pages as additional context when there is anything relevant; `claude`
(PostToolUse), `vibe` (`post_tool`) and `opencode` (`execute.after`) inject new `mango inbox` messages for worker
sessions after each tool call. Messages sent to an idle session still need `mango inbox --wait` on the receiving side —
the hooks only fire while tools run.

## Storage Layout

All installed code, memories, wiki pages, review packs, and metrics stay outside your repositories:

| Path | Contents |
| --- | --- |
| `~/.config/mango-tools/` | Installed tools, `memory/<project>/`, `wiki/<project>/`, `packs/<project>/`, `tools.json`, `providers.json`, optional `orchestration.json` user roster |
| `~/.local/state/mango-tools/` | Per-conversation measurements used by `mango-tools --stats` |
| `~/.local/bin/mango-tools` | Launcher script (`~/.bun/bin/mango-tools` fallback) |
| `~/.local/bin/mango-mem` | Launcher script when `mango-mem` is installed |
| `~/.local/bin/mango-wiki` | Launcher script when `mango-wiki` is installed |

## Architecture

Provider adapters live under `adapters/` and are discovered dynamically via `adapters/registry.ts`. Hook-capable providers run per-event hook entrypoints (`adapters/antigravity/hooks.ts`, `adapters/claude/hooks.ts`, `adapters/gemini/hooks.ts`, `adapters/opencode/hooks.ts`, `adapters/vibe/hooks.ts`) that dispatch into `core/dispatch.ts`; the vibe adapter writes `$VIBE_HOME/hooks.toml` (`session_start`, `pre_agent`, `post_tool`), syncs skills to `$VIBE_HOME/skills`, and appends a marked rules block to `$VIBE_HOME/AGENTS.md`; the opencode adapter installs its plugin at `$XDG_CONFIG_HOME/opencode/plugins/mango-tools/index.ts` and syncs skills to `$XDG_CONFIG_HOME/opencode/skills`. Each tool is a self-contained folder with a `tool.ts` exporting its `session` rule, `reminder` line, optional `gates` / `gate` / `after` hooks, binary `needs`, doctor `checks`, and optional `SKILL.md`. `mango-mem` and `mango-wiki` share the generic markdown store in `core/store.ts` (frontmatter, path-glob matching, worktree-aware project buckets via `git rev-parse --git-common-dir` in `core/paths.ts`, and the CLI flag parser in `core/cli.ts`); `core/inbox.ts` provides the non-blocking `mango inbox --json` drain used by the worker inbox hook. The installer registers no stop hooks: rules reach the agent through the session prompt and the per-turn reminders.

## Development and Releases

```bash
bun test
```

Every `@mango-ade/tools` version bump or npm publish must update `tools/README.md` and the root `README.md` before publishing. See [../docs/release.md](../docs/release.md).

## License

MIT
