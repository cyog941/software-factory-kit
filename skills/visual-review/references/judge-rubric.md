# Judge rubric

Answer each row with pass, fail or not shown. "Not shown" on a required row means BLOCKED.

| Area | A pass looks like this | Severity if it fails |
|---|---|---|
| **Task** | A first-time user reaches the result and can prove it | blocker |
| **Truth** | The screen shows what is really stored. No invented success | blocker |
| **Data safety** | Input survives a failure, a retry does not duplicate, risky actions ask or can be undone | blocker |
| **Access** | Everything works by keyboard, focus is visible, controls have names | major |
| **Legibility** | Text contrast at least 4.5:1, large text 3:1. Nothing cut off or overlapping | major |
| **Phone** | No sideways scrolling, the main action is reachable, targets are at least 24 px and better 44 px | major |
| **States** | Loading, empty, error and success exist and help | major |
| **Hierarchy** | The first glance lands where the brief says | major |
| **Language** | Plain, specific, consistent labels | minor, or major when it misleads |
| **Consistency** | Same patterns, spacing and type as the rest of the product | minor |
| **Craft** | Alignment, rhythm, no layout shift, real content fits | minor |

## Judge prompt

```text
You are the independent visual reviewer. You did not build this. Do not edit anything.
Captures, in order: <folder>. Measurements: <capture.json>. Commit: <sha>.
First describe what each screen wants from the user, from the picture alone.
Then read the request: <spec and design brief>.
Go through the rubric. Confirm each measurement before you report it.
Answer with PASS, REVISE or BLOCKED for that commit. For each finding give the severity,
the capture file, the place on the screen, what happens, why it matters and the smallest fix.
```

## Reading the measurements

| In `capture.json` | Usually | Can be harmless when |
|---|---|---|
| `page-error`, `console-error` | A real defect | A third-party script is blocked in the test environment, or the flow provokes a failure |
| `http-error`, `request-failed` | A broken call | The flow provokes the error on purpose, or navigation cancelled it |
| `sideways-scroll` | Content wider than the phone | Never on a phone size |
| `small-target` | Hard to tap | There is enough empty space around it |
| `unnamed-control` | Invisible to screen readers | Never |
| `image-without-alt` | Missing description | Decorative images need an empty `alt`, not a missing one |

The script does not measure contrast, reading order, focus or wording. Those are yours.

## A useful finding

> **major**, `390x844-03-save-it.png`, bottom: the Save button sits under the cookie notice. A phone user cannot finish. Fix: give the page bottom padding equal to the height of the notice.

Not useful: "The layout could feel more modern."

## Comparing with a reference

With an approved design or the previous version, compare blind: label them A and B, ask which serves the task better and what exactly decides it. Swap the order and ask again.
