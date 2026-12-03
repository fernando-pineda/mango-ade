---
name: mango-wiki
description: >-
  Per-project wiki pages stored outside the repository, with path-scoped retrieval (`paths:` globs) and the
  `mango-wiki` CLI. Use before working in an area covered by wiki pages, and save lessons, maps, and E2E notes
  when you learn something a new session would need.
---

# mango-wiki

Wiki pages are plain `.md` files stored outside the repository in `~/.config/mango-tools/wiki/<project>/`, keyed by
the repository's main directory (git worktrees share the main repository's bucket). Pages of non-git ancestor
folders up to your home directory (the bucket of `~`, then of each plain parent folder) apply to every project
below them. `INDEX.md` is a regular page that the `--brief` output lists first.

## Frontmatter

```yaml
---
name: e2e
description: How to run and debug this project's E2E suite
paths:
  - crates/mango-daemon/**
  - e2e/**
---
Body markdown...
```

- `description` (optional): one line shown in `ls` and `--brief` output. Falls back to the first content line.
- `name` (optional): display title; defaults to the id.
- `paths` (optional): globs or directory prefixes relative to the repository root. Omit `paths` for project-wide pages.
- IDs can be flat (`e2e`) or nested (`deploy/vps`).

## Usage

From the shell (`mango-wiki` or `mango-tools wiki`):

```sh
mango-wiki for crates/mango-daemon/src/lib.rs
mango-wiki for crates/mango-daemon/src/lib.rs --brief
mango-wiki get e2e
mango-wiki ls
mango-wiki search daytona
mango-wiki set deploy/vps -d "VPS deploy notes" -p "scripts/**" <<'BODY'
...
BODY
mango-wiki rm old-note
mango-wiki dir
mango-wiki migrate --from ~/.prime/agent/wiki
```

Pass `--project <dir>` or `--cwd <dir>` to target another project. `migrate --from <dir>` copies a legacy wiki
into the new store without deleting the source; run it once per machine.

## Rules

- Call `mango-wiki for <path>` before working in an area so you load its lessons, maps, and E2E notes.
- Save a page in the same turn when you learn a hard-won fact a new session would have to rediscover: gotchas,
  verified procedures, external system quirks, where things live outside the repo. Do not ask first.
- One page per topic; update or remove outdated pages instead of adding duplicates.
- Use absolute dates, never "yesterday" or "next week".
- Do not save what the code, git history, or `mango-mem` memories already show, and never save secrets, tokens or passwords.
