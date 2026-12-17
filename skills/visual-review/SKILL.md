---
name: visual-review
description: Use when a change affects what people see or click, when an interface needs a design brief before it is built, when screenshots or captures of a running app are needed as evidence, or when a screen or flow must be judged for usability, responsiveness, accessibility or visual quality.
---

# Visual Review

Green tests do not show whether a person can use a screen. This skill has two parts: a short brief **before** the build, and a judged look at the running result **after** it. A script collects the evidence. An independent judge decides. Neither does the other's job.

## Before the build: the brief

For a new screen, a new pattern or a changed main flow, fill in the [design brief](references/design-brief.md). Fifteen lines are enough: who, what for, what to notice first, the primary action, existing patterns to reuse, what can disappear, how people recover.

When the direction is uncertain, show a sketch, a captured comparison or a clickable draft to the owner first. A changed label needs no brief.

## After the build: the evidence

1. **Start the candidate.** Run the app from the checkout with the exact commit, with safe test data. Confirm that this process answers on the address. An old server on the same port is the most common false PASS.
2. **Write the flow.** Cover the changed path and its states. [Flows](references/flows.md) has the format and an example. The same file later drives `demo-video`.
3. **Capture.** Run the script from the project folder. The path is relative to this skill's folder:

   ```bash
   node <this skill>/scripts/capture.mjs --url http://localhost:3000 --flow flow.mjs --commit <sha> --out <evidence folder>
   ```

   It captures each step at 1440x900 and 390x844 (repeat `--viewport 768x1024` for other sizes) and writes `capture.json` with the commit and its measurements. For pages without interaction, use `--path /pricing --path /login` instead of a flow. `--help` lists all options.

| Exit code | Meaning | Do |
|---|---|---|
| 0 | Every step was captured | Judge it |
| 1 | A step failed | Usually a real defect. Reproduce it by hand |
| 2 | Wrong usage, or the checkout is at another commit | Fix the call |
| 3 | Playwright or its browser is missing | Install it, or capture by hand as the message explains. Until then the review is BLOCKED |

For native apps, use the simulator or device tools. Name the files the same way, `<size>-<number>-<step>.png`, and write `capture.json` next to them. The factory accepts a PASS only with this file:

```json
{
  "version": 1,
  "status": "captured",
  "commit": "<full sha>",
  "dirty": false,
  "shots": [{ "viewport": "390x844", "step": "Home", "file": "390x844-01-home.png" }],
  "failures": []
}
```

Record only what you really captured. Every size needs its own PNG, exactly as wide as the size says and at least as high, in pixels. If the project's sizes do not fit the device, the owner sets `visual.viewports` in `factory.yaml`.

## Required coverage

Cover what applies, and name what you leave out.

- Desktop and phone width.
- Loading, empty, success and error.
- A failed save keeps the input. A retry does not duplicate.
- No permission.
- Keyboard only, with visible focus.
- The result after a reload.

## The judgment

The judge fills the `visual-qa` slot, did not build the change, and belongs to another model family than the builder. One judge looks at the **whole ordered set**, because problems often sit between two screens.

1. Look at the captures before you read the spec. Note in one sentence what each screen seems to want from you.
2. Go through `capture.json`. Each measurement is a lead, not a verdict. Confirm it in the picture or in the app.
3. Score with the [rubric](references/judge-rubric.md).
4. Use the app yourself when the change is large, when the owner will approve it, or when a capture cannot answer the question. Pictures do not prove that a flow works.

## Verdict

| Verdict | When |
|---|---|
| `PASS` | The task is finished unaided, every required state was seen, no blocker or major finding |
| `REVISE` | An observed failure. Each finding names the capture, the place, what happens, why it matters and the smallest fix |
| `BLOCKED` | Evidence is missing. Name the capture or device test that would settle it |

Judge against the brief, the product's own patterns and the rubric. Personal taste is a minor finding at most. Missing evidence is never a PASS.

The verdict belongs to one commit. After a repair, capture again and judge the changed screens and their neighbors.

## Keep the evidence clean

- Synthetic names and data only. Captures end up in pull requests.
- Attach the three or four captures that carry the decision. Keep the full set in the evidence folder.
- Do not commit captures to the repository.
