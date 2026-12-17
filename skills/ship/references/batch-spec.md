# Batch spec

Use this when several related outcomes need a shared plan. A batch is grouped by a user outcome or a dependency, not by the day the requests arrived. Serious verified bugs and prerequisites go before optional features.

Someone should understand page one in two minutes. Details go below it.

```markdown
# <Outcome in plain words>

Status: draft | approved by <role> on <date>
Sources: <issues, documents, with revision or hash>
Base: <commit the analysis was made against>

## Decision needed
What we build, what we leave out, and the one or two choices the owner must make.

## Who it is for
One person, one situation, what they can do afterwards that they cannot do today.

## Coverage
| Request | Disposition | Evidence today | Package |
|---|---|---|---|

## Not included
What was cut, and what would bring it back.

## Packages
### 1. <name>
Outcome:
Owns:
Depends on:
Behavior and failure cases:
Acceptance checks:
Risk lane: green | yellow | red
Undo:

## Order
Contracts first, then waves: [1] → [2, 3] → [4]

## Other surfaces
Mobile, API, command line, documentation, demo data: yes | later | not affected

## Open questions
Only those that block a package, with who can answer.
```

## Before you ask for approval

- [ ] Every source request has a row in the coverage table, including the declined ones.
- [ ] Every "Build" row was checked against current code, not against memory.
- [ ] Each package could be merged and undone alone.
- [ ] Each acceptance check can fail.
- [ ] The smallest useful first delivery is package 1.
- [ ] Something was cut.

A request to write a spec ends here. A request to build an already approved spec goes on without asking again.
