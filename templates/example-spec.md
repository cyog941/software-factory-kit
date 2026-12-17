---
title: Keep form input when saving fails
# Drafts are ignored. Delete the next line when a spec is ready to build.
status: draft
priority: 3
labels: [example]
---

# Keep form input when saving fails

This is an example and is marked as a draft, so the factory will not build it. Copy it for your own
work, or delete it.

## Outcome

A user can retry a failed save without typing anything again.

## Acceptance

- Entered values survive a failed request.
- Retrying creates exactly one record.
- Reloading the page shows the saved record.

## Constraints

Keep the existing layout and permissions.
