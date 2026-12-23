# Use it with Grok Bot

Grok Bot is a manager app that can run a team of bots, use connectors and run commands on the owner’s registered computer. The team uses the same factory roles and checks as any other agent.

## 1. Prepare your project

You need Node.js 20 or newer, git and the coding agents or subscriptions you already use. Independent review needs a model family that did none of the building. T3 Code is optional.

Register your computer with Grok Bot for local commands. [Install the command](../README.md#60-second-quick-start), then run these in your project. Skip `init` if the project already has a factory configuration.

```bash
sfactory init
sfactory doctor
```

## 2. Add the team

Open the [team pack](../templates/grok-bot/) and paste the [setup prompt](../templates/grok-bot/SETUP-PROMPT.md) into one Grok Bot chat. The bot asks about your project and sets up seven roles and their schedules. Check its report for any steps that need your access.

## 3. Connect the work source

Choose [one source](configuration.md#where-work-comes-from) in the factory configuration. For local work, put a ready Markdown spec in `specs/inbox/`. The example is a draft. For GitHub Issues, Linear or Jira Cloud, connect the matching tracker, check that the factory can read the project and label one item `factory:ready`.

Run `sfactory run --dry-run` and check that it finds the intended item before starting work.

## 4. Run one item

Use `sfactory run --once` for a command-driven run. If you use T3 Code, keep the [local runner](t3-code.md) for factory runs and add MCP if the manager needs to watch or stop threads from outside.

1. The project manager checks capacity. The lead assigns a plan, lane and capability slots using the [factory roles](../skills/software-factory/references/roles.md).
2. Each builder works in a separate worktree and branch. The guardrails engineer reports leftovers.
3. The lead sends the request, commit and references to an independent code reviewer. For visible changes, the design reviewer tries the flow and checks the captures.
4. The lead gives a second opinion on yellow and red work. QA verifies the exact commit, preview and checks. At level 1 you approve and merge every change. QA is the only bot allowed to merge when the level permits it.

Bots message each other only when someone must act, with no acknowledgements or FYI messages. Pull requests carry a short plain-English description and verification evidence, without model names, signatures or comment walls.

Bots take engineering, QA, scope and process decisions to the lead. The lead bundles owner decisions into as few questions as possible. Only the owner can approve red work, spending, permission changes or higher autonomy. [Approval rules](configuration.md#risk-and-approval) still apply at every level.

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
