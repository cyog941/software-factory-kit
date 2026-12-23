# The line, step by step

```text
queued → planning → building → reviewing → visual_qa → ready_for_approval → completed
                        ↑___________|___________|
                          one batch of repairs          any step can end in: blocked
```

`visual_qa` applies to interface changes. Everything else skips it.

## Gates

| To leave | This must be true |
|---|---|
| planning | The outcome is testable, and it does not exist yet |
| building | The work is committed, the required checks pass on that commit, no leftovers remain |
| reviewing | A reviewer from another model family returned PASS for that commit |
| visual_qa | The rendered result was seen at desktop and phone width and passed |
| ready_for_approval | The person, or the configured level for this lane, approved that commit |
| completed | The merge commit is on the base branch. If the base had moved, the checks ran again on the combined result first |

## Verdicts

Every review ends in one of three words, with the commit it judged.

- **PASS**: the reviewer tried to break it and it holds.
- **REVISE**: at least one blocker or major finding, each with evidence.
- **BLOCKED**: it could not be judged. The verdict says what is missing.

A missing verdict, an unreadable verdict or a verdict about another commit counts as BLOCKED, never as PASS.

## Limits

- One full review, then at most two follow-ups that check the repairs. All findings go back in one batch.
- One cleanup pass per item. Cleanup reports clutter and does not redesign. Small green changes can skip it.
- Review depth follows the risk lane. See [running the factory continuously](operations.md#risk-decides-the-review).
- Three failed builds block the item.
- Move a long conversation to a fresh thread between turns six and eight. Hand over the request, the plan, the branch, the commit, the open findings and the evidence.
- A material change of scope is a new item with its own review.

## Read and steer a running factory

```bash
sfactory status
sfactory budget
sfactory run --item <id>
sfactory run --item <id> --approve
```

Receipts in `.factory/receipts/` explain every finished or blocked item. Read the receipt before you retry. To undo a delivered item, revert its merge commit with `git revert -m 1 <merge>`.

## Run the line by hand

Use this when the command is not available. It is the same line with the same gates.

1. **Queue.** Pick one spec from `specs/inbox/` and move it to `specs/active/`. Learn the line on one item at a time. Once it is routine, run independent items in parallel within the work-in-progress caps in [operations](operations.md#work-in-progress).
2. **Question.** Use the `dessa-software` quick gate. Search the code and open pull requests: the outcome may already exist.
3. **Isolate.** Start from the current base branch in a separate worktree:
   ```bash
   git fetch origin
   git worktree add -b factory/<id> ../<repo>-<id> origin/main
   ```
   A worktree separates files only. Give each run its own port, database, session and environment, and confirm which process and commit answers on a local address before you trust what it shows.
4. **Plan.** At most 40 lines: outcome as checks, the smallest change, failure cases, how to undo it.
5. **Build.** Commit with tests. Run the project's checks yourself and note the commit.
6. **Review.** Open a new session with a model from another family. Give it the spec, the base commit and the candidate commit. Do not give it the builder's explanation. Use the prompt below.
7. **Repair.** Send all findings back at once. Commit, run the checks, ask for a follow-up. Stop after two follow-ups.
8. **Look.** For visible changes, use `visual-review`. For larger ones, add `demo-video`.
9. **Approve and merge.** Follow the release gate in the `ship` skill.
10. **Record.** Move the spec to `specs/completed/` or `specs/blocked/`, write the receipt, remove the worktree after checking that nothing in it is unsaved.

The receipt stays with the spec and in `.factory/`. A pull request gets the short description from [pull requests](pull-requests.md).

### Review prompt

```text
You are the independent REVIEWER. You did not write this change. Do not edit anything.
Request: <spec text>
Candidate: <commit>. See it with: git diff <base>...<commit>
Try to break it: unmet acceptance checks, edge cases, lost or duplicated data, broken error and
retry paths, missing authorization, missing tests, code that could be deleted.
A claim in a commit message is not evidence.
Answer: PASS, REVISE or BLOCKED, the commit you reviewed, and for each finding the severity
(blocker, major, minor), the evidence and the smallest fix.
```

### Receipt

```markdown
# <title>
- Result: completed | blocked (reason)
- Commit: <sha>, merged as <sha>
- Checks: <command>: passed
- Review: <verdict>, independent
- Seen: <captures or video, commit>
- Not verified: <be specific>
- Undo: git revert -m 1 <merge>
```
