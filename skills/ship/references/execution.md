# Execution

## Before the first edit

- Update your view of the base branch and note its commit.
- Confirm that nobody else is changing the same files. Never edit another worker's branch.
- Write down which requirement each package satisfies and how you will prove it.

## Package ownership

Split work only where the pieces are independent. Each package has:

| Field | Meaning |
|---|---|
| Outcome | One sentence a user would recognize |
| Owns | Files and responsibilities nobody else touches |
| Contract | Types, endpoints or data shapes agreed before parallel work starts |
| Failure cases | What goes wrong and what the user then sees |
| Proof | Tests and evidence required |
| Undo | How to take it back out |

Agree on shared contracts first and merge them first. Then run dependency waves. One owner integrates and tests the combined result, because parts that pass alone can fail together. Without parallel agents, run the same packages one after the other.

Keep a pull request near 400 changed lines, without generated files. From 401 to 800, say why it is not split. Over 800 needs approval to stay one change, unless the lines are tests. Unrelated changes are always split.

## Bug fixes

1. Reproduce it on the base branch. Note the exact steps and the result.
2. Write a test that fails for that reason.
3. Find the cause. A fix you cannot explain is a guess.
4. Fix it and watch the test pass.
5. Search for the same mistake elsewhere. Report further cases. Fix them only within scope.

If you cannot reproduce it, say so. Add the logging or the question that would settle it. Do not ship a hopeful change as a fix.

## Interface work

Cover the states people meet, not only the ideal one:

- loading, empty, success and error;
- a failed save keeps the input, and a retry creates one record;
- no permission, expired session;
- keyboard only, visible focus, phone width;
- the saved result is still there after a reload.

Every visible control works or is absent. No "coming soon" buttons.

## Data and integrations

- Use synthetic data in an isolated environment.
- Make writes safe to repeat.
- Read the result back from the destination. A success message is a claim.
- Split destructive migrations: add, copy, switch, and remove later in a separate change.

## Code comments

Comment only where the code cannot say why. A comment that explains a workaround is a sign to fix the cause. When the same mistake happens twice, add a lint rule, a type or a test instead of a note.

## Review packet

Give the reviewer this and nothing about how the work went:

```text
Request and acceptance checks: <text or link>
Base: <sha>   Candidate: <sha>
Checks run on the candidate: <command>: <result>
Evidence: <captures, video, output>
Known limits: <what was not verified>
```

## Coverage table

| Requirement | Disposition | Where | Proof | Status |
|---|---|---|---|---|
| Input survives a failed save | Build | `src/form` | test name, capture 03 | verified |
| Draft is restored after login | Verify | already in base | steps and result | verified |
| Offline queue | Defer | | needs a storage decision | open |

A row without proof is not done.

## Pacing

- Push repairs together. Each push can trigger checks and reviewers again.
- Stop when a repair round moves nothing. Another round will not either.
- Hand a long conversation to a fresh one between turns six and eight, with the packet above, the branch and the open findings.
