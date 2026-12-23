# Attach it to a pull request

Attach the file. Do not commit it, because videos stay in the history forever.

## Limits on GitHub

| | |
|---|---|
| Formats | `.mp4`, `.mov`, `.webm`. H.264 plays in the most browsers, and the recorder writes it |
| Size | 10 MB for repositories on a free plan, up to 100 MB on paid plans |
| Who can see it | Public repository: anyone with the link, without signing in. Private: people with access to the repository |

The recorder aims for 10 MB. For a larger file, shorten the flow, or set `--max-mb` to what your plan allows.

## Where it goes

Put the video in the Evidence section of the pull request description. Use a separate comment only when the description cannot be edited. Save this as `evidence.md`. The video line stands alone in its paragraph.

```markdown
### Walkthrough of `<short sha>`

![](walkthrough.mp4)

**Shows:** <the outcome in one sentence>
**Scenes:** 0:00 goal, 0:08 failed save, 0:15 retry, 0:22 after a reload
**Simulated:** <what, or "nothing">
**Not shown:** <states or devices that were not recorded>
SHA-256: `<from walkthrough.json>`
```

## With the GitHub command line

Newer versions can upload media. Check first:

```bash
gh pr comment --help | grep -- --attach
gh pr comment <number> --body-file evidence.md --attach walkthrough.mp4
```

Run it in the folder with the video, so that the path in the comment matches. You need write access to the repository.

If `--attach` is missing, update `gh`. Or open the pull request in the browser, drag the file into the comment box and wait for the link before you send it.

## Without an upload

Keep the files in the evidence folder and write in the pull request where they are, with the checksum and the transcript. Never upload a private walkthrough to a public file host to get a link.

## Afterwards

Open the pull request, play the video once and compare the commit next to the video with the head of the pull request. If the head moved, the video is out of date.
