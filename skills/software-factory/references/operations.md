# Running the factory continuously

The line in [lifecycle](lifecycle.md) describes one item. A team runs many items at once. These rules keep it moving without lowering the bar.

## Work in progress

- Start with at most 3 items in build and 2 waiting for final testing or merge.
- Raise the caps, for example to 5 and 4, only while the model plans and CI have headroom. Lower them again when usage nears its limit.
- Run independent work in parallel up to the caps. Serialize only when usage is close to its limit or two items change the same files.
- Never leave builders idle while ready work exists and the caps have room. A recurring check by the coordinator finds idle builders and assigns the next ready item.
- Never stall the whole factory on one blocked item or on one person. Move to the next ready item and bring the blocker to its owner.

## Risk decides the review

| Lane | Review |
|---|---|
| Green: documentation, copy, small proven fixes | One independent review. Heavy extra gates, such as a cleanup sweep or a product review, can be skipped |
| Yellow: ordinary features and integrations | One independent review plus at most two follow-ups |
| Red: money, login, permissions, security, migrations | Proof of the behavior and its undo, the independent review, and escalation to the owner |

Every lane keeps one independent review from another model family. Risk changes how much extra checking is added, never whether the builder is checked.

## Size

Keep a pull request near 400 changed lines, not counting generated files.

| Size | Rule |
|---|---|
| Up to 400 | Fine |
| 401 to 800 | Say in one line why it is not split |
| Over 800 | Needs approval to stay one change, unless the lines are tests |
| Unrelated changes | Always split, at any size |

## The merge queue

- Final testing and merging happen in a fixed order, one pull request at a time on the full-test runner.
- When a pull request in front has a merge conflict and is being resolved, a later pull request with no conflict and passed gates may go ahead of it. The runner never waits idle for a conflict.
- Resolve conflicts with a normal merge commit from the base branch, never a rebase or force push. Show the resolution of each conflicted file to the coordinator. Ask for a short review of that resolution when it changed logic, permissions or tests.
- After each merge, confirm the deployed result before the next item merges, and bring every waiting branch up to date with a merge commit.

## Machine hygiene

Builder and test machines fill up with worktrees, build output and caches. Check free disk space and memory on a schedule, and remove finished worktrees and stale build output before they block a build. Never delete work that is not committed and pushed.

## Talking between agents

Send a message to another agent only when it must act. Include the record, the action and any blocker. No acknowledgements, no "done" notices and no FYI messages. Progress is visible in the tracker, the pull request checks and `sfactory status`.

## What counts each week

Count outcomes, not pull requests. A raw pull request count rewards splitting work and tells you nothing about users.

| Measure | Floor or use |
|---|---|
| Independently verified user outcomes | Hard weekly minimum |
| Substantive tracker deliverables, a parent counted once | Hard weekly minimum |
| Share of the week's commitments completed | Hard weekly minimum |
| Known critical bugs shipped | Must be zero |
| Median time from start to verified | Watch the trend |
| Live breakages and recovery time | Watch the trend |
| Actual quota and CI spend | Watch against the budget |

Set the floors for your team and write them down. The ceiling stays open.
