# Grok Bot team pack

Seven manager bots share the [factory roles](../../skills/software-factory/references/roles.md). Coding agents do the implementation, independent review and testing.

## Team at a glance

| Bot | Factory role | Main job |
|---|---|---|
| [Lead / CTO Coordinator](lead-coordinator.md) | Coordinator and Overseer | Own engineering quality, scope and the order of work. |
| [Project Manager](project-manager.md) | Coordinator (triage) | Keep the next item ready without overloading the team. |
| [Backend Builder](backend-builder.md) | Builder | Implement the agreed behaviour and test it. |
| [Frontend Builder](frontend-builder.md) | Builder | Build the agreed flow and capture it for visual review. |
| [Product / Design Reviewer](product-design-reviewer.md) | Visual reviewer | Try the flow as a first-time user. |
| [QA & Release Engineer](qa-release-engineer.md) | Release gate | Verify the exact commit before release. |
| [Guardrails Engineer](guardrails-engineer.md) | Cleanup gate | Find leftovers and keep routine checks within limits. |

The lead assigns the Architect and Reviewer roles to coding agents as needed. The code reviewer must come from a model family that wrote none of the change.

## Keep it moving

The team runs independent items in parallel within work-in-progress caps, keeps builders busy while ready work exists, lets clean pull requests pass a conflicted one in the merge queue, and counts verified outcomes each week instead of pull requests. See [running the factory continuously](../../skills/software-factory/references/operations.md).

## Deploy the team

Paste the text in [SETUP-PROMPT.md](SETUP-PROMPT.md) into one Grok Bot chat. Follow the [setup guide](../../docs/grok-bot.md) to check the first item. At level 1 the owner approves and merges every change.

## How the bots talk

Keep the request, commit, evidence and decisions with the tracker item or local spec. A pull request carries only a short plain-English description and its verification evidence: no model names, effort levels, bot signatures, thread ids or review comment walls. See the [pull request rules](../../skills/software-factory/references/pull-requests.md).

Message another bot only when it must act. Include the record, the action and any blocker. No acknowledgements, no "done" notices and no FYI messages.

## One-Click Grok Bot Templates

Public Grok Bot templates for each role will be linked here. Until then, the setup prompt deploys the same team.

| Role | Template link |
|---|---|
| Lead / CTO Coordinator | Coming soon |
| Project Manager | Coming soon |
| Backend Builder | Coming soon |
| Frontend Builder | Coming soon |
| Product / Design Reviewer | Coming soon |
| QA & Release Engineer | Coming soon |
| Guardrails Engineer | Coming soon |
