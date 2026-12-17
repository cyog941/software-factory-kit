---
name: dessa-software
description: Use when scoping a feature, spec or sprint, reviewing a pull request, screen, flow or architecture for unnecessary parts, judging whether a first-time user can finish a task unaided, or cleaning up dead code, dependencies, feature flags, branches and worktrees.
---

# DESSA for Software

The best change often removes something. Start by asking what can disappear from the product or the code, then make the rest obvious. A first-time user should see what to do next, get feedback at once and reach a result they can verify.

## Quick gate

Before any build:

1. What breaks if we never build this?
2. Who notices, and when?
3. Have we proved that this approach works?

If nothing breaks, or nobody notices for weeks, recommend against it. If the need is real and the approach is not proven, build a throwaway test first. If both hold, go on.

## The five steps, in order

1. **Delete** features, screens, fields, options, code and dependencies that do not serve the outcome.
2. **Edit requirements** until each one has a person, a reason and a test.
3. **Simplify** to one main path with safe defaults and a way to recover.
4. **Speed up** the user's way to a result, and your own feedback loop.
5. **Automate last**, when repeated runs have proved the checks and their failure handling.

Apply each step only to what survived the one before. [The steps](references/steps.md) has the questions and exit tests.

## Prefer

- Deleting code to refactoring it. Reusing a screen to adding one.
- One user's complete path to five half paths. Hide nothing unfinished behind a button: leave the button out.
- One owner for each fact. Derived values are computed, not stored twice.
- Plain words and good defaults to settings.
- Technology you already run to technology you would like to run.
- Solving today's case to preparing for an imagined one.

## Use it by role

| You are | Do this |
|---|---|
| Planning | Quick gate, then one outcome, explicit cuts and an acceptance test. See [spec and architecture prompts](references/review-prompts.md#spec-and-architecture) |
| Building | Work through the [change checklist](references/review-prompts.md#change-checklist) before you ask for review |
| Cleaning up | Search the [deletion targets](references/deletion-targets.md). In a review, report clutter only. In an approved cleanup, remove it and test what is left |
| Judging a flow | Run the first-time-user gate below |

## First-time-user gate

For substantial interface changes. The judge is independent, and gets **only a role, a goal and a realistic starting screen**. No spec, no code, no walkthrough, no hints.

1. Try to finish the task using only what the screen shows.
2. Note the first hesitation: what you expected and what happened.
3. Verify the result by reopening it.
4. Only then read the spec and check the remaining states and devices.

| Decision | Meaning | Factory verdict |
|---|---|---|
| `SHIP` | Finished unaided, every required state and device passed | PASS |
| `BLOCK` | Someone hesitated, needed help or saw a failure | REVISE |
| `EVIDENCE_MISSING` | No failure seen, but something required is untested | BLOCKED |

Only `SHIP` clears the gate. A screenshot supports a visual opinion, never a claim that the flow works. After a fix, repeat it with a fresh judge, because the first one now knows the way. The [scorecard](references/review-prompts.md#first-time-user-scorecard) says what to record.

## Safe cutting

- Reversible and inside your scope: cut it, then test the shorter path.
- Shared, stored or irreversible: show evidence that it is unused, name the risk and the way back, and get approval.
- Never remove validation, permission checks, transactions, retries or audit records just because they look like extra layers.
- "I found no references" is weak evidence for yearly jobs, external callers and older clients.
- About one in ten cuts coming back is healthy. It is a sign of boldness, not a quota.

## Report

Decision first. Then the evidence, the cuts, the smallest change that remains and how to verify it. Mark everything you could not test.

Adapted from the five-step process that Elon Musk has described publicly. For tools, processes and organization, use `dessa`.
