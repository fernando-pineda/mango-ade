---
name: memory-md
description: >-
  Per-project memory kept as markdown files outside the repository. Use it when the user states a decision, corrects
  you or shares a preference, when you learn a fact the code does not show (a machine, a location, a procedure that
  worked), and before working on a topic an existing memory covers.
---

# memory-md

The memory of a project is a folder in `~/.config/mango-tools/memory/<project>/`. The exact path is in the session
rules. It never goes inside the repository.

## Files

`MEMORY.md` is the index. It is loaded at the start of every session, so keep each line short:

```
- [Deploy flow](deploy-flow.md): staging deploys from develop, production needs a tag
- [Review style](review-style.md): the user wants one PR per task, no drafts
```

Each memory is one file:

```
---
name: deploy-flow
description: Staging deploys from develop, production needs a tag
type: project
---
Staging deploys on every merge to develop. Production deploys only from a tag `v*`.
Why: a bad merge reached production in March. How to apply: never suggest deploying a branch to production.
```

Types:
- `user`: who the user is, their role and what they know.
- `feedback`: how the user wants the work done, corrections and confirmed choices. Add why and how to apply it.
- `project`: decisions, constraints, deadlines and facts that the code does not show.
- `reference`: where things are and how to reach them (machines, services, folders outside the repository,
  dashboards, documents, accounts, channels) and the procedure that worked.

## Rules

- Read the memory file before you work on what it covers. The index line is only a pointer.
- Save in the same turn in which you learned it, without asking the user first. Write the file, then add or update
  its line in `MEMORY.md`.
- One memory per topic. Update the existing file instead of adding a second one.
- Delete or fix a memory that the code, the user or a check proved wrong.
- Use absolute dates, never "yesterday" or "next week".
- Do not save what the code, the git history or the project documents already show.
- Do not save secrets, tokens or passwords.
