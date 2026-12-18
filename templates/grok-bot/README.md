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

## Deploy the team

Paste the text in [SETUP-PROMPT.md](SETUP-PROMPT.md) into one Grok Bot chat. Follow the [setup guide](../../docs/grok-bot.md) to check the first item. At level 1 the owner approves and merges every change.

## How the bots talk

Keep the request, commit, evidence and decisions on the pull request or tracker item. For local work, keep them with the spec. Message another bot only when it must act. Include the record, the action and any blocker. Skip FYI messages.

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
