# Weekly review

Thirty minutes, once a week, with the person who owns the factory. After an incident, hold one for that incident alone and do not wait.

| Rhythm | Look at |
|---|---|
| After each item | Receipt complete? Anything surprising goes into the notes |
| Weekly | Scorecard, repeated findings, up to three proposals |
| Monthly | Are the configured models still available? Rules without use |
| Quarterly | Compare models per slot on similar work. Review the autonomy level |

## Collect the facts by hand

Use the base branch, and write down the period.

```bash
git log --first-parent --merges --since="7 days ago" --format="%h %cI %s" main     # merged changes
git log --first-parent --since="7 days ago" --grep="^This reverts commit" --format="%h %cI %s" main
git log --first-parent --since="7 days ago" -i --grep="^hotfix" --grep="^fix.forward" --format="%h %s" main
git diff --shortstat <merge>^1 <merge>                                             # size of one change
```

- **Change fail rate:** reverts and urgent fixes, divided by delivered changes. With five changes a week, one failure moves it by 20 points. Look at a month before you react.
- **Recovery time:** from the broken change to its repair. It needs the link between both. `git revert` writes it. For a fix forward, add a line `Fixes-Forward: <sha>` to the commit message.
- **Lead time and deployment frequency:** from your deployment records. Without them, write "unknown".
- **First-pass review rate:** from the receipts.

## Questions that find causes

1. Which item took longest, and what was it waiting for?
2. Which finding appeared in more than one item?
3. What did a person have to catch that the factory should have caught?
4. Which check or review never found anything? Plant a defect to see if it still works.
5. Which item should not have been built?

## Proposal format

```markdown
### <what changes>
- Kind: deletion | regression test | simplification | rule
- Evidence: <items, commits, count>
- Would have caught: <past cases it was tried on>
- Costs: <time per item, false alarms>
- Owner and review date:
- Undo:
```

Put accepted proposals into `specs/inbox/` as ordinary items. Write rejected ones down in one line with the reason, so that next week does not start from zero.

## Comparing models

Change the mapping in `models.yaml`, never the skills. Compare on similar items and on first-pass acceptance, defects found later, repair rounds, time to a verified result and cost. A handful of items shows a direction and proves nothing. Never promote a model on speed alone.
