---
name: factory-retro
description: Use when a week of factory work should be reviewed, when the same review finding or failure keeps coming back, after a revert or an incident, when someone wants delivery metrics, or when rules, skills and checks have piled up and need pruning.
---

# Factory Retro

The factory improves by learning from evidence, and by becoming smaller. A retro produces **at most three proposals**. "Nothing to change" is a good result.

## Run it

```bash
sfactory retro --since 7d
```

This reads the git history and the factory's own records, and writes:

- `.factory/retros/<date>.md`: speed week over week, scorecard and proposals for the period. `sfactory report` writes the same as one HTML page to share;
- `.factory/failure-modes.md`: what reviewers keep finding. The table between the markers is generated. Notes outside the markers are kept.

Without the command, collect the same facts by hand. See [weekly review](references/weekly-review.md#collect-the-facts-by-hand).

## Then think

The command counts. The judgment is yours.

1. **Read the evidence** behind the numbers: receipts of blocked items, findings that came back, reverts.
2. **Find the first point where it could have been caught.** The reviewer noticed late. Which earlier step could have made it impossible?
3. **Choose the strongest remedy that fits**, from the top:

   | Order | Remedy |
   |---|---|
   | 1 | Delete the thing that fails |
   | 2 | Make the mistake impossible: a type, a constraint, a default |
   | 3 | An automated test or check |
   | 4 | A clearer spec template or a smaller item |
   | 5 | A written rule or skill, when nothing above works |

4. **Try it on the past.** Would the change have caught the real cases? Would it have stopped good work?
5. **Write at most three proposals**, each with evidence, owner, cost and a date to look again.
6. **Prune.** For every rule you add, look for one to remove.

A lesson from a single case is an anecdote. Record it and wait for the second one, unless it caused real harm.

## Scorecard

| Measure | Question |
|---|---|
| Lead time for changes | How long from the first commit to running for users? |
| Deployment frequency | How often do changes reach users? |
| Change fail rate | What share needed a revert or an urgent fix? |
| Failed deployment recovery time | How long until it was repaired? |
| Deployment rework rate | What share of deployments was unplanned repair? |
| First-pass review rate | What share passed the first independent review? |
| Cost per completed item | How many agent calls, and how much of the allowance? |
| Verified user outcomes | How many changes were independently verified to work for users? |
| Substantive deliverables | How many tracker deliverables were finished, a parent counted once? |
| Commitments completed | What share of the week's commitments was finished? |
| Start to verified | What is the median time from starting an item to verifying it? |

Judge the week by verified outcomes, not by the number of merged pull requests. A pull request count rewards splitting work. Set a hard weekly floor for outcomes, deliverables, commitments and zero known critical bugs shipped, and keep the ceiling open.

The first five follow [DORA](https://dora.dev/guides/dora-metrics/). Three habits keep them honest:

- **No data is "unknown", never zero.** The command sees merges, not deployments. Say so when you use a merge as a stand-in.
- **Compare with your own past**, not with other teams, and never rank people.
- **Read pairs together.** Faster delivery with more failures is not an improvement.

## Memory of failures

Keep an entry when a failure could come back. [Failure modes](references/failure-modes.md) has the format, an example and the rules for removing entries. Before planning similar work, read the entries that apply to it, and only those.

## Pruning

Check each rule, skill, check and agent:

- Did it change an outcome in the last 90 days?
- Would anyone notice if it were gone?
- Does a test now cover what it says?
- Does it have an owner, a reason and a review date?

No to all of them: propose its removal. Deleting a rule needs the same evidence and the same review as adding one. Leave safety limits alone, however quiet they are.

## Limits

- Proposals go through the normal line, as specs with an independent review. A retro changes nothing by itself.
- Never use a retro to raise autonomy, budgets, review limits or permissions. Present the evidence and let the owner decide.
- Keep names of people, customers, secrets and raw conversations out of retro files.

## Report

Three lines on the period. The scorecard with changes since last time. Up to three proposals. What was removed. What could not be measured.
