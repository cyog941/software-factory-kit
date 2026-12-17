# Failure modes

`.factory/failure-modes.md` holds a generated table of repeated findings. Below it, keep short entries for the ones worth remembering. Text outside the generated markers survives every run.

## Entry

```markdown
## <name in kebab-case, the same as the review category>
- Failure: what the user or the system experienced
- Trigger: the situation in which it happens
- Detection: how to find it quickly
- Prevention: the test, type or default that stops it, with a link. "None yet" is allowed
- Applies to: files, features or kinds of change
- Evidence: items and commits
- Review by: <date>
```

## Example

```markdown
## duplicate-on-retry
- Failure: a retried save created the same record twice
- Trigger: a timeout after the server had already stored it
- Detection: send the same request twice and count the records
- Prevention: unique request key, covered by `tests/save-retry.test.ts`
- Applies to: every form and webhook that creates records
- Evidence: items 12 and 19
- Review by: 2027-03-01
```

## Keep it useful

- **One failure, one entry.** Update the existing one and add the new evidence.
- **Stable categories.** Reviewers should reuse an existing category name, so that repetition becomes visible.
- **Write the situation, not the story.** Nobody needs to know who did it.
- **Remove an entry** when a test makes the failure impossible, when the feature is gone, or when the review date passes without a new case. The git history and the receipts keep the past.
- **Under 20 entries.** If it grows beyond that, the prevention column is not doing its job.
- **Nothing private.** No customer data, names, secrets or copied conversations.

## Use it

- **Planning:** read the entries whose "Applies to" matches, and turn them into acceptance checks.
- **Building:** write the test for the matching entry first.
- **Reviewing:** try the trigger. Do not mention entries that do not apply.
