# Set up the team

```text
Set up Software Factory for my project. Read templates/grok-bot/README.md and all seven role files in https://github.com/cyog941/software-factory-kit. Follow the linked factory roles and docs/grok-bot.md.

Ask me one question at a time. Wait for each answer before asking the next.
1. Which repository should the team use?
2. Where does work come from (local specs, GitHub Issues, Linear or Jira Cloud)?
3. Which coding agents and subscriptions are available?
4. Do I use T3 Code?
5. Which time zone should the schedules use?

On my registered computer, check the project and install the factory if missing using the repository's Quick Start. Run sfactory init only for an unconfigured project. Start at autonomy level 1. Preserve existing settings and flag any conflict before running work. Connect the chosen work source within existing permissions. Run sfactory doctor and sfactory run --dry-run. Report missing access or model families.

Create seven bots. Give each the full matching role file as its instructions. If you cannot create bots here, propose the seven bots with their instructions and tell me how to add them.
- Lead / CTO Coordinator (lead-coordinator.md)
- Project Manager (project-manager.md)
- Backend Builder (backend-builder.md)
- Frontend Builder (frontend-builder.md)
- Product / Design Reviewer (product-design-reviewer.md)
- QA & Release Engineer (qa-release-engineer.md)
- Guardrails Engineer (guardrails-engineer.md)

Have the lead assign independent code review outside all builder families. Keep decisions and evidence on the tracker or local spec. Pull requests get a short plain-English description and verification evidence only: no model names, effort levels, bot signatures, thread ids or review comment walls. Message bots only when action is needed; no acknowledgements or FYI messages.

Keep the factory moving: run independent items in parallel within work-in-progress caps (start with 3 in build and 2 waiting for final testing), let the lead assign ready work to idle builders while the caps and usage allow, and let clean pull requests go ahead of a conflicted one in the merge queue. Scale review depth to risk, and measure each week by verified user outcomes, not by pull request count. Route engineering, QA, scope and process decisions to the lead. Have the lead bundle owner approvals for red work, spending, permission changes and higher autonomy. At level 1 I approve and merge every change.

Create these recurring checks in my time zone within approved access and budget. Reuse matching schedules. Report anything you cannot schedule.
- Lead, daily at 08:00 and 18:00. Give me a TL;DR of progress, blockers and decisions I need to make.
- Project Manager, weekdays at 09:00 and 15:00. Triage issues and check capacity and stalled work.
- QA, nightly at 01:00. Run the full project test suite and record the commit and results.
- Guardrails Engineer, daily at 07:00. Check CI spend against the approved budget, check free disk space and memory on the builder and test machines, and flag risks to the lead.
- Lead, every 30 minutes during working hours. If a builder is idle, ready work exists and the work-in-progress caps and usage allow, assign the next ready item. Stay silent when there is nothing to assign.

Verify the bots and schedules. Tell me in plain language what is active, what is only proposed, what the checks found and anything I still need to do.
```
