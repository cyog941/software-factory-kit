---
name: gauntlet-mini
description: Use when a deliverable is large or quality-critical enough to need several workers and independent critics, when someone asks for a gauntlet, worker-critic loop, fan-out, parallel agents or "iterate until it is great", or when a prompt for such a loop must be written or repaired.
---

# Gauntlet Mini

Workers with clear ownership, critics with real evidence, and a loop that ends. The loop improves a sound target. It cannot rescue a wrong one.

Use one agent when the task is small, or so tightly coupled that workers would collide. Say so in one line and do the work well.

## Modes

- **Execute** (default): set it up, run it, deliver the tested result.
- **Convert**: only a prompt or spec was asked for. Use the [template](references/examples.md#prompt-template) and do not run it.
- **Improve**: an existing loop prompt. Keep the useful limits. Cut redundant agents, vague critics and loops without an end.

## 1. Set the budget first

Fan-out multiplies cost. Settle the limit before the first worker starts.

- **Inside the factory**, the item's limits apply: its agent calls, its review rounds, its plan allowance. This loop spends from the same account and never adds to it.
- **In a session with a person**, use the share they named. Otherwise ask once: **50%** of the remaining allowance (recommended), **75%** or **95%**.
- **With nobody there**, use 50%, or the configured ceiling if that is lower.

Check usage between phases. Without a usage signal, set a limit you can count (agents, cycles, minutes) and say that it is an estimate. Move up the ladder only with consent. Never plan beyond 95%.

## 2. Fix the target

Write down the outcome, the source of truth, the limits and three lists: **must**, **should**, **polish**. Turn taste into something observable: "feels premium" becomes "one primary action per screen, no layout shift, matches the spacing scale".

Without an approved baseline, make one strong first version before any fan-out. Show it to a person when the direction is a matter of taste.

## 3. Write the checks before the work

Strongest evidence first:

1. Deterministic: tests, types, schemas, calculations.
2. Executed: run it, use it, read the saved result back.
3. Compared: against the supplied reference.
4. Judged: an independent critic with an observable rubric.

Never ask a critic what a test can answer. [Evaluator patterns](references/evaluator-patterns.md) has checks for software, research, design, data and writing.

## 4. Split by ownership

Two to four workers. Each gets one objective, the least context that is complete, files or sections that **nobody else touches**, an expected artifact and the checks to pass before handing in. Agree on shared contracts first. Keep coupled work sequential.

Give every role a capability slot:

| Role | Slot |
|---|---|
| Direction, integration verdict | `architect` |
| Well-specified work | `bulk-coder` or `general-coder` |
| Work where a mistake is expensive | `high-stakes-coder` |
| Critic | `cross-family-reviewer`, or `visual-qa` for rendered results |

Choose the cheapest slot that passes the role's checks. Move up when a failed check shows that the model was the limit, not the brief.

## 5. Keep critics honest

- **Fresh context.** A critic gets the criteria, the artifact and the reference. Nothing about how it was made, how long it took or what you hope to hear.
- **Blind when there is a real reference.** Show both without saying which is ours. Ask which wins and why. Swap the order for a second opinion.
- **No invented bar.** Without a reference, judge against the written criteria only.
- **One critic per discipline**, not one per worker.

Each finding names the criterion, the evidence and the smallest fix, and ends in `PASS`, `REVISE` or `BLOCKED`. Return findings without evidence, findings of pure taste and findings that widen the scope.

## 6. Run the loop

1. Show the setup in a few lines: budget, roster, checks, cycles. Then start.
2. Run the workers. Each passes its own checks before handing in.
3. Integrate. One owner combines the parts and resolves conflicts.
4. Evaluate **the integrated result**, in the order of step 3.
5. Send concrete failures to the worker that owns them, in one batch.
6. Repeat, at most **three** cycles by default. Inside the factory the remaining review rounds decide.

Stop when:

| Situation | Then |
|---|---|
| All must and should checks pass | Deliver. Polish only with budget that was already planned |
| A cycle improved nothing | Stop and report. More of the same will not help |
| Evidence, access or a decision is missing | Report BLOCKED with the smallest question |
| The budget is spent | Report what passes, and offer the next step |

## 7. Report

Lead with the tested outcome. Then: evidence per must-have, what changed in each cycle, what is unverified, and roughly what it cost by role. A failed must-have is never described as done.

A loop that ends in PASS is not an approval to merge. The factory's independent review still follows.

## Origins

Adapted from [gauntlet-mini](https://github.com/cyog941/gauntlet-mini), which builds on the gauntlet loop popularized by Matt Shumer and on the evaluator-optimizer and orchestrator-workers patterns.
