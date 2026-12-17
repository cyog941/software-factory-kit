# Review prompts

## Change checklist

**Delete**
- [ ] The change should exist. Reusing or deleting something would not solve it.
- [ ] No unrelated edits, dead code, unused packages, debug output or stray files.

**Edit requirements**
- [ ] The observed problem and the person behind it are named.
- [ ] Every new field, option, package and service has a reason.

**Simplify**
- [ ] One purpose, one testable outcome, the fewest files and states.
- [ ] The main path holds from input through validation, permission and storage to reading it back.
- [ ] A failed or repeated request leaves the data correct.
- [ ] Every visible control works. No placeholder, no invented success message.

**Speed up**
- [ ] For a bug: a test that failed before the fix and passes after it.
- [ ] The relevant checks ran on this commit. Skips are listed.

**Automate last**
- [ ] New checks, jobs or agents pass the [readiness list](steps.md#5-automate-last).
- [ ] Temporary flags have an owner, an end and a tested fallback.

For interface changes, attach the verdict of an independent judge. The author cannot issue it.

## First-time-user scorecard

Prompt for the judge:

```text
You are <role>, using this product for the first time. Goal: <goal>. Start here: <address>.
Use only what the screen tells you. Think aloud in one line per step.
Stop when you can prove that the goal is reached, or when you are stuck.
```

| Record | How |
|---|---|
| Outcome | Goal, start, device, and proof after reopening |
| Steps | All clicks or taps with detours. Screens and required fields separately |
| Time | From first view to verified result. Mark it as an estimate unless a real new user was timed |
| First hesitation | Where, what was expected, what happened |
| Words | Confusing labels, with a plain replacement |
| Dead ends | Where someone guessed, needed help or lost work |
| States | Empty, loading, error, success: pass, fail, untested or not applicable |
| Phone | Reach, target size, keyboard covering the action, slow connection |

Then decide: `SHIP`, `BLOCK` or `EVIDENCE_MISSING`. For a block, give the step, the expected and actual behavior and the smallest fix. For missing evidence, give the test and what would pass it.

A narrow browser window cannot prove thumb reach or real keyboard behavior. If those matter, name the device test as missing.

## Spec and architecture

| Step | A feature | A design |
|---|---|---|
| Delete | What happens without it? Is there a screen that nearly does it? | What breaks without this service, queue or cache? |
| Edit requirements | Who asked, after seeing what? | Which limit is measured, and which is assumed? |
| Simplify | One main path, recovery, acceptance checks, explicit cuts | The smallest change to what already runs |
| Speed up | The cheapest honest test with a new user | Both designs on the same load, with numbers |
| Automate last | Which steps are proven? | Which checks belong in CI, and who answers when they fail? |

End a design review with the condition that would change the decision, for example "revisit when the query takes longer than 300 ms at peak".

## Example

**Request:** "Add export to PDF, spreadsheet and image, with a settings page."

- **Delete:** support messages show one need. People send the monthly list to someone without an account.
- **Edit requirements:** the recipient only reads it. Nobody asked for an image or for settings.
- **Simplify:** a print style for the existing list, and the browser's own "save as PDF".
- **Speed up:** test it with the two people who asked, this week.
- **Automate last:** no scheduled exports until someone sends it three months in a row.

**Decision:** narrow. One style sheet instead of an export system.
