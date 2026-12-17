# What can go

A reversible cut that keeps the outcome is the default. The right-hand columns name what must survive.

## Screens and flows

- A start page whose only use is opening the next page.
- A field that the system already knows, or that nobody reads.
- A picker with one possible choice.
- A confirmation for something that could simply be undone.
- A success message that must be dismissed before the result appears.
- Two labels for the same action.
- A chart, tab or filter that changes nobody's next decision.

Keep context, accessible names, error recovery and a deliberate confirmation for things that cannot be undone. A hidden gesture that saves a tap and needs an explanation is a bad trade.

## Code

- Unreachable branches, commented-out code, unused exports, debug output.
- Wrappers that only forward. Options that always have the same value.
- Home-made helpers that the language or an existing dependency provides.
- Derived state stored next to its source, and the code that keeps the two in step.
- Tests, fixtures and jobs for behavior that no longer exists. Keep every test that protects a user outcome.
- Comments that repeat the code.

Check dynamic imports, generated entry points and configuration before you trust a search. After removing a dependency, update the lockfile, build from clean and use the affected path.

## Architecture

| Could go | Because | Must survive |
|---|---|---|
| A separate service | A module would do | Isolation and scaling that are really needed |
| A queue | The request is fast and reliable enough | Work in progress after a crash |
| A cache | An indexed query meets the target | Peak load, measured |
| A search service | The database can search it | Result quality people rely on |
| Live updates | Refresh on return is enough | Decisions that cannot wait |
| A client-side store | The server response is the state | Unsaved input and offline drafts |
| An internal API layer | There is one consumer | Other clients, permission checks |

For stored data: check retention duties and the way back. Retire the writers, then the readers, then the data, in separate changes.

## Feature flags

1. Look up the live value for every environment and audience.
2. Ask the owner whether the rollout is finished and what a rollback needs.
3. Test the winning path, then remove the losing path and its tests.
4. Delete the setting after every deployed version has stopped reading it.

Keep switches that turn off something dangerous.

## Branches and worktrees

Age is a hint and never proof.

```bash
git branch --merged origin/main              # merged with a merge commit
git log --oneline origin/main..<branch>      # commits that exist only here
git worktree list
git -C <worktree> status --short --ignored   # unsaved, untracked and ignored files
```

- A squash merge leaves commits that look unmerged. Compare the content, not the hashes.
- Look for an open pull request, dependent branches and a running process before you remove anything.
- Remove a worktree with `git worktree remove <path>`. When git refuses, read why. Do not force it.
- Someone else's branch, or unique work: report it and leave it.

## Report a cut

`<location>: remove <what>, because <evidence>. Check with <step>. Way back: <how>.`
