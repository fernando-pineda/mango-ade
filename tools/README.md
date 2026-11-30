# mango-tools

Skills, rules, turn reminders and hooks for coding agents, in one installer. It is independent of the Mango daemon and
CLI. Antigravity CLI (`agy`) is the only harness supported today; a harness is one folder in `adapters/`.

```
tools/setup.sh                      # pick the tools in a list
tools/setup.sh --tools bun-tools,memory-md
tools/setup.sh --all
tools/setup.sh --off [tool]         # stop the rules of every tool or one; measurements keep running
tools/setup.sh --on [tool]
tools/setup.sh --stats              # steps per turn by set of active tools
tools/setup.sh --uninstall [tool] [--purge]
```

It needs `bun` and `agy`. `bun-tools` also needs `rg`, `diff` and `git`; `coding-best-practices` needs `npx`.

| Tool | What it installs |
|---|---|
| `bun-tools` | One Bun script per step for searches, reads, edits and commands, with edit history, undo and recipes. Skill, rules, reminder, gate on the native shell and file tools. |
| `memory-md` | Per-project memory files, loaded at session start and maintained every turn. Skill, rules, reminder. |
| `mango-ade` | The `mango` skill from `skill/mango`. Skill only. |
| `de-slop-communication` | Writing rules for replies and messages. Skill, rules, reminder, a check of the final reply. |
| `coding-best-practices` | Code rules, best-practice skill search per stack with `npx skills`, a review pack per project. Skill, rules, reminder. |
| `mango-orchestration` | Task triage with a builder, reviewer and advisor model per level. Rules and reminder only. The model table is `mango-orchestration/providers/<harness>.json`. |

Everything is stored outside your repositories:

- `~/.config/mango-tools/`: the installed tools, `recipes/`, `memory/<project>/`, `packs/<project>/`.
- `~/.cache/mango-tools/history/`: the edit history of `bun-tools`, kept 7 days.
- `~/.local/state/mango-tools/`: measurements per conversation.

One hook process runs per harness event. Each tool is a folder with a `tool.ts` that declares its parts: session rule,
turn reminder line, gate, check after a tool call, request at the end of a turn, and skill.

The installer banner is drawn with [ascii.rest](https://github.com/bas3line/ascii) (MIT).
