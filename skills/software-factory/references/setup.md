# Set up the factory in a repository

Setup writes files into someone's repository. Ask first, then show what changed.

## With the command

```bash
sfactory init --plan          # lists what it would add, writes nothing
sfactory init                 # asks a few questions
sfactory doctor               # checks tools, models, checks and tracker
sfactory demo                 # runs the whole line with simulated agents, no account needed
```

Without a person at the terminal, use `sfactory init --yes`. It picks safe defaults: autonomy level 1, and GitHub issues only where they already work, else local specs. It only adds files. `--force` replaces existing ones, so use it only when the person asked for that.

`sfactory install` links the bundled skills into the folders that each agent reads, and adds the factory section to an existing `AGENTS.md`. Add `--copy` where links are not possible.

## What you get

| Path | Purpose | Commit it? |
|---|---|---|
| `factory.yaml` | Checks, autonomy, limits, tracker | Yes |
| `models.yaml` | Which model fills which slot | Yes |
| `FACTORY.md` | The short version for people and agents | Yes |
| `specs/inbox` and its siblings | The queue as files | Yes |
| `.factory/` | State, receipts, worktrees, evidence | No |

## Settings that matter most

1. **`checks.required`.** The commands that must pass, as argument arrays. A factory without real checks only moves mistakes faster. If the repository has none, adding one useful test is the first item for the line.
2. **`project.base_branch`.** The branch that receives merges.
3. **`autonomy.level`.** Stay at 1 until several items in a row passed review the first time and nothing had to be reverted.
4. **Branch protection on the server.** Local rules can be bypassed by anyone with push access. Where the server cannot enforce the separation between builder and release, do not merge automatically.

## First item

Choose something small, visible and easy to undo. Put it in `specs/inbox/`:

```markdown
---
title: Keep form input when saving fails
priority: 2
---

# Keep form input when saving fails

## Outcome
A user can retry a failed save without typing anything again.

## Acceptance
- Entered values survive a failed request.
- Retrying creates exactly one record.

## Constraints
Keep the existing layout and permissions.
```

Preview with `sfactory run --dry-run`, then start it with `sfactory run --once`.
