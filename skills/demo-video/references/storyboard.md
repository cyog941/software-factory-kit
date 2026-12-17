# Storyboard

| Scene | On screen | Caption | Proves |
|---|---|---|---|
| Goal | The starting point | "Create a task, even when the connection drops" | What this is about |
| Action | Title is entered | "One field to fill in" | The normal path |
| Failure | The request fails (simulated) | "Saving fails (simulated). The text stays" | Recovery |
| Retry | Save again | "Retry saves it once" | No duplicate |
| Proof | Reload, open the list | "Still there after a reload" | It is really stored |

That is five steps in the flow file. Write the captions first: if they tell the story alone, the video will too.

## Rules of thumb

- **One idea per scene**, with a caption of at most ten words.
- **Reading time:** about 1.8 seconds per scene is the default. Use `--hold 2500` for longer captions.
- **Order by value.** Someone who stops after 20 seconds has seen the main point.
- **Start in the app.** No title slide, no login, no tour.
- **Size:** 1280x720 stays readable inside a pull request. Use `--size 390x844` for a phone flow, and record two short videos instead of one mixed one.
- **Sound is optional.** The captions must be enough. If you add narration, keep it to the meaning and do not read the captions aloud.

## Scenes that help an owner decide

- Before and after, when an existing behavior changes.
- The permission case: what someone without access sees.
- The undo, when the action can be undone.
- For work without a screen: the command, its output, and the stored result read back.
