# Review prompts

## Full audit

```text
Apply DESSA to <subject>, strictly in order. Use evidence from <sources>, and mark assumptions.
1. Delete: which parts can go without changing the outcome? What would we notice, and when?
2. Edit requirements: who needs each remaining part, and what proves it?
3. Simplify: what is the shortest complete path, including recovery?
4. Speed up: where does the time go? What is the cheapest honest test?
5. Automate last: which repeated steps pass the readiness checklist? What stays manual?
End with the decision, the cuts, what you kept on purpose, the smallest next step and its measure.
```

## One question per step

| Step | Ask |
|---|---|
| Delete | If this vanished tonight, who would call tomorrow? |
| Edit requirements | Who asked for this, and what did they see happen? |
| Simplify | Could a new colleague do it on Monday? |
| Speed up | What are we waiting for right now? |
| Automate | Who finds out when it silently stops? |

## New proposal

- [ ] The problem is described without naming the solution.
- [ ] Someone has the problem today.
- [ ] Doing nothing was considered, with its real cost.
- [ ] Something existing cannot do it.
- [ ] The first version can be tried within days and stopped without loss.
- [ ] It replaces something. Name it.

## Example

**Subject:** a daily summary that an agent writes from all open tickets.

- **Delete:** nobody opened it for nine days. Two people said they look at the board instead.
- **Edit requirements:** one real need is left. The on-call person wants to know about items stuck for two days.
- **Simplify:** one message, only when something is stuck.
- **Speed up:** try it by hand for a week with a saved filter.
- **Automate last:** not yet. First see whether the messages lead to action.

**Decision:** stop the daily summary. Try the filter for one week. Owner: the on-call person.
