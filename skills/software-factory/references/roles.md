# Roles and authority

A role is a permission, not a personality. One agent may fill different roles on different items. On one item, builder and reviewer are always separate.

| Role | May | May not |
|---|---|---|
| Coordinator | Move items, assign roles, enforce limits | Write product code, judge quality |
| Architect | Read everything, write the plan | Edit code |
| Builder | Commit in its own worktree and branch | Push to the base branch, merge, approve |
| Cleanup gate | Report leftovers, once per item | Redesign, block on taste |
| Reviewer | Read, run, try to break, return a verdict | Edit, commit, approve its own family's work |
| Visual reviewer | Use the running app, capture, return a verdict | Edit, judge from code alone |
| Overseer | Give a second opinion on yellow and red work | Replace the owner's approval on red work |
| Release gate | Verify the commit and its evidence, merge | Change the candidate |
| Owner | Approve, raise limits, accept the result | |

## Choosing a slot for the work

1. Does it touch money, identity, permissions, security or stored data? Use `high-stakes-coder`, however small the diff.
2. Is it mainly what people see? Use `ui-coder`, with direction from `ui-architect` when the pattern is new.
3. Is it repetitive, low risk and covered by tests? Use `bulk-coder`.
4. Otherwise use `general-coder`.

Start with the cheapest slot that can pass the checks. Move up when a failed check shows that the model was the limit, not the spec.

## Independence

- Compare the **underlying model family**, not the product, provider or account.
- If several families wrote parts of the change, the reviewer belongs to none of them.
- Reviewers get the request, the commit and the references. They do not get the builder's reasoning, the number of attempts or the hoped-for answer.
- When two reviews disagree, reproduce the disputed behavior. Evidence decides, not a vote.

## What nobody in the factory may do alone

- Raise its own permissions, autonomy, budget or review limit.
- Read or reveal production secrets, or use live customer data.
- Run destructive database operations.
- Force-push, or push straight to the base branch.
- Send messages, spend money or publish outside the approved work.
