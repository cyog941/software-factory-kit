---
name: demo-video
description: Use when someone should see a change working without running it, such as a walkthrough for a pull request, an owner approval for a user-facing or high-risk change, or a release demo, or when a screen recording has to become a small shareable MP4.
---

# Demo Video

A short video of the real app, recorded from one exact commit, that lets the owner decide. It shows that the change works, including the moment when something goes wrong.

Make one for major or high-risk changes that people can see. For a small fix, two captures from `visual-review` say more in less time. The setting `visual.video` in `factory.yaml` decides for the factory.

## 1. Plan the scenes

Four to seven scenes, 30 to 90 seconds. Tell it as a story: goal, action, **failure and recovery**, result, proof after a reload. [Storyboard](references/storyboard.md) has a template and an example.

## 2. Prepare

- Reuse the flow file from `visual-review`. Both skills share [one format](../visual-review/references/flows.md). Rename the steps if needed, because each name becomes a caption.
- Start the app from the candidate's checkout, with invented people and data.
- Run the flow once with the capture script. Record only what already works.

## 3. Record

Run it from the project folder. The path is relative to this skill's folder:

```bash
node <this skill>/scripts/record.mjs --url http://localhost:3000 --flow flow.mjs --commit <sha> --title "Saving survives a failure" --out <evidence folder>
```

| File | Content |
|---|---|
| `walkthrough.mp4` | The video, with captions, the pointer and the short commit in the corner |
| `transcript.md` | The scenes with their times, for people who cannot or will not watch |
| `01-….png` | One picture per scene |
| `walkthrough.json` | Commit, address, checksum and size of the video |

Something else made the recording (a terminal, a simulator, a phone)? Convert it: `node <this skill>/scripts/record.mjs --input recording.mov`.

| Exit code | Meaning | Do |
|---|---|---|
| 0 | Recorded. Read the `WARN` lines: without ffmpeg there is only a `.webm` file | Check it |
| 1 | A step failed. `failed.webm` is for debugging only | Fix the app or the flow |
| 2 | Wrong usage, or the checkout is at another commit | Fix the call |
| 3 | Playwright or its browser is missing | Install it, or record by hand and use `--input` |

## 4. Check it as a stranger

Watch it once, without sound, at normal speed.

- [ ] The first five seconds show what this is about.
- [ ] Every caption can be read in time, and nothing important is under the caption bar.
- [ ] The failure and the recovery are visible.
- [ ] The final state is proved by a reload or by opening it again.
- [ ] No real names, customer data, tokens, private addresses or notifications.
- [ ] The commit is the one waiting for approval, and the recorder did not warn about uncommitted changes.

## 5. Attach it

Put the video, the transcript and the commit into the pull request. [Attach it to a pull request](references/pr-attachment.md) has the commands, the size limits and a comment template. Uploading publishes it: do it only when you may write to that pull request.

## What a video proves

It shows that one path worked once, on one commit. It does not replace tests, the independent review or the visual verdict. When the candidate changes, an older video is out of date: record it again, or say clearly that it shows the earlier commit.

Never cut out a failure, speed up a slow screen without saying so, or show mocked behavior as if it were real. If something was simulated, the caption says so.
