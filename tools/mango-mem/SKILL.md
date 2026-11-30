---
name: mango-mem
description: >-
  Per-project and global markdown memory system outside the repository, with path-scoped retrieval (`paths:` globs),
  nested IDs, CLI (`mango-mem`) and `bun-tools` `mem.*` helpers. Use before editing an area covered by memories and
  whenever the user states a decision, corrects you, or you learn a non-code fact.
---

# mango-mem

Memories are plain `.md` files stored outside the repository in `~/.config/mango-tools/memory/<project>/` (and
`~/.config/mango-tools/memory/_global/` for global memories). `MEMORY.md` is maintained automatically as an index.

## Frontmatter

```yaml
---
name: tabs-layout
description: Browser and terminal tab rules in desktop viewer
type: project
paths:
  - apps/desktop/src/tabs/**
  - apps/desktop/src/display/**
---
Body markdown...
```

- `type`: `user`, `feedback`, `project`, or `reference`.
- `paths` (optional): globs or directory prefixes relative to the repository root. Omit `paths` for project-wide memories.
- IDs can be flat (`deploy-flow`) or nested (`deploy/vps`, `decisions/ui`).

## Usage

Inside `mango-tools run` (`bun-tools`):

```ts
await mem.for("apps/desktop/src/tabs/tab-strip.tsx")
await mem.get("deploy/vps")
await mem.ls()
await mem.search("daytona")
await mem.set("tabs/rules", "Remove fixed Display tab...", {
  description: "Desktop tab strip and browser toolbar rules",
  type: "feedback",
  paths: ["apps/desktop/src/tabs/**", "apps/desktop/src/display/**"],
})
await mem.rm("old-note")
```

From the shell (`mango-mem` or `mango-tools mem`):

```sh
mango-mem for apps/desktop/src/tabs/tab-strip.tsx
mango-mem get deploy/vps
mango-mem ls
mango-mem search daytona
mango-mem set tabs/rules -d "Desktop tab rules" -t feedback -p "apps/desktop/src/tabs/**" <<'BODY'
Remove fixed Display tab...
BODY
mango-mem rm old-note
mango-mem reindex
```

Pass `--project <dir>` or `--cwd <dir>` to target another project, or `--global` (`{ global: true }`) for cross-project memories.

## Rules

- Call `mem.for(path)` / `mango-mem for <path>` before working on a file or directory so you load path-scoped memories.
- Save in the same turn without asking when the user states a decision, corrects you, or shares a preference, or when you learn an external fact (machine access, locations outside the repo, working procedures, constraints).
- One memory per topic; update or remove outdated memories instead of adding duplicates.
- Use absolute dates, never "yesterday" or "next week".
- Do not save what the code or git history already shows, and never save secrets, tokens or passwords.
