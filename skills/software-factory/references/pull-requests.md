# Pull requests, comments and corrections

A pull request should read like the work of a careful engineer: what changed, why, and the proof that it works. Everything else is noise that goes stale and hides the evidence.

## The description

Keep it short and in plain English:

```markdown
## What changes, and why
<one to three sentences>

## Evidence
- <check>: passed, on <commit>
- <screenshot, video or test output that shows the result>
- <database steps and how to undo them, if any>

**Not checked:** <what, or "nothing">
```

Leave out of the title, description, commits and comments:

- which model, agent or effort level wrote or reviewed the change;
- "Built by", "Coded by", "Reviewed by" lines, bot signatures and footers;
- thread, session or run identifiers;
- review, QA or cleanup reports pasted as comment walls;
- status updates, acknowledgements and handoff notes between agents.

The audit trail lives where it belongs: status checks on the commit, the review verdict for that commit, the local receipt in `.factory/receipts/`, and the tracker item. `sfactory` follows this itself: it opens pull requests with a short description and keeps the full receipt on the machine that runs it.

Attach the few screenshots or the video that carry the decision to the description. Add a new comment only to report a defect or to answer a question.

## Code comments

Write a comment only where the code cannot say why: a non-obvious constraint, a deliberate trade-off, an external quirk. Delete comments that repeat the code. Never add a comment to explain a workaround; fix the cause instead.

## Corrections as code

Prose is the weakest guardrail, because it goes stale and agents quote it to justify the next workaround. When the same mistake happens a second time, turn the correction into something that fails on its own:

| Prefer | Example |
|---|---|
| Delete the cause | Remove the option that allowed the mistake |
| Make it impossible | A type, a constraint, a default, a narrower interface |
| Catch it automatically | A lint rule, a guardrail test, a CI check |
| Only then, prose | A line in the spec template or a skill |

A pull request that fixes a repeated mistake should add that check, not another paragraph of instructions.

## Reviews use evidence

Reviewers judge the diff, the checks that ran on the commit, and what they can run or see: tests, captures, a running app. A well-written summary is not evidence, and a missing summary is not a defect.
