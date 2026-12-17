---
name: dessa
description: Use when deciding whether to start, keep, buy, grow or automate something such as a tool, process, meeting, report, check, agent or project, when a workflow feels heavy, or when someone asks what to cut. For product features, interfaces, code and architecture use dessa-software.
---

# DESSA

Subtract before you add. Question before you build. Prove it by hand before you automate it.

1. **D**elete what the outcome does not need.
2. **E**dit the requirements until only proven ones remain.
3. **S**implify what survived.
4. **S**peed up the simple version.
5. **A**utomate last.

**The order is the value.** The common mistake is to run it backwards: automate a process, speed up the automation, and find out a year later that nobody needed it. Apply each step only to what survived the one before.

## Quick gate

For a fast "should we do this?":

1. What breaks if we never do it?
2. Who would notice, and when?
3. Has someone done it by hand often enough to know that it works?

| Answer | Recommend |
|---|---|
| Nothing breaks, or nobody notices for weeks | Do not do it |
| Real need, unproven approach | The cheapest honest trial, with an end date |
| Real need, proven approach | Go to the five steps for anything larger than a day |

If the person still wants to go ahead, run the full pass and respect their decision afterwards.

## Full pass

Read [the steps](references/steps.md) for the questions and the exit test of each one. [Deletion targets](references/deletion-targets.md) lists places to look. [Review prompts](references/review-prompts.md) has ready-made audits.

Answer in this shape:

```text
Decision: do | narrow | try | keep as is | stop
Why: <the evidence that decided it>
Cut: <what goes, and how to bring it back>
Kept on purpose: <what looked removable and is not, with the reason>
Smallest next step: <one action, with an owner>
How we will know: <what to measure, and when to look>
```

## Bias

- Fewer parts over better parts.
- One user before many personas. One path before variants.
- One source of truth before two that are synchronized.
- Deleting over improving. Improving over adding.
- Proven and boring over new and clever.
- A person doing it once over a system doing it never.

## Limits of subtraction

- Find out why a thing exists before you remove it. "I do not know what it is for" is a question, not a reason.
- Safety, legal duties, access control, backups and the ability to undo are requirements. Simplify how they are met. Do not delete them because nothing went wrong lately.
- If you never have to bring anything back, you are cutting too carefully. About one in ten is a healthy sign. It is a feeling for the right boldness, **not a quota** and never a reason to delete something.
- Prefer cuts you can undo. For the others, get the owner's approval, check for hidden users and keep a way back.
- Recommending a cut does not authorize it. Other people's work is theirs to delete.

## In the factory

Use it on the factory itself: every agent, rule, check, handoff and report has to earn its place. `factory-retro` brings the evidence, DESSA decides what goes.

Adapted from the five-step process that Elon Musk has described publicly.
