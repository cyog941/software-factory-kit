<div align="center">

<img src="assets/hero-banner.svg" width="100%" alt="Software Factory. A work item moves along a factory line: plan, build, review, fix, ship. At review it is stamped AI SAID NO. After the fix it ships.">

<br>

[![CI](https://github.com/cyog941/software-factory-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/cyog941/software-factory-kit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-10B981)](LICENSE)
[![Node.js 20 or newer](https://img.shields.io/badge/node-%3E%3D20-10B981)](package.json)
[![Pull requests welcome](https://img.shields.io/badge/PRs-welcome-F59E0B)](CONTRIBUTING.md)

**Your agents build it. Another agent checks it. You control what ships.**

[Quick start](#60-second-quick-start) ·
[Use it with Grok Bot](#use-it-with-grok-bot) ·
[How it works](#how-it-works) ·
[See the AI say no](#see-the-ai-say-no) ·
[Models and budgets](#budget-tiers) ·
[Skills](#the-eight-skills) ·
[FAQ](#faq)

</div>

---

An agent that grades its own homework usually passes. Software Factory puts your coding agents on a line where nobody does: one agent builds, an agent **from a different model family** tries to reject the result, and nothing merges until the evidence matches the exact commit.

It is a small command line tool and eight portable skills. It runs on your machine, uses the agents you already have, and starts with a setting where you approve every merge.

<div align="center">
<br>
<a href="https://youtu.be/mjtRYqpF2Ww"><img src="https://img.youtube.com/vi/mjtRYqpF2Ww/maxresdefault.jpg" width="640" alt="Watch on YouTube: I Built an AI Agent Team That Checks Its Own Code"></a>
<br>
<b>▶ <a href="https://youtu.be/mjtRYqpF2Ww">I Built an AI Agent Team That Checks Its Own Code</a></b>
<br>
<sub>The video shows the idea. This repository lets you run it.</sub>
<br><br>
</div>

## 60-second Quick Start

You need [Node.js](https://nodejs.org) 20 or newer and git. Run this in the project you want to work on:

```bash
npx --yes github:cyog941/software-factory-kit init --yes
npx --yes github:cyog941/software-factory-kit demo
```

`init --yes` looks at your project, asks nothing and writes safe defaults. It **only adds files**: whatever exists stays exactly as it is and is listed as skipped. Put `--plan` in place of `--yes` to see every file first, or leave both out to answer a few short questions. `demo` runs a complete line in a temporary folder. It needs no API keys and leaves nothing behind.

> [!NOTE]
> npm 12 and later answer `EALLOWGIT`, because they no longer install from git without permission. Allow it for this one command: `npx --yes --allow-git=all github:cyog941/software-factory-kit init --yes`

The first start takes about a minute, because npm builds the command from source. Everything below uses the short command `sfactory`. Get it by [installing from source](#install-from-source), or keep typing `npx --yes github:cyog941/software-factory-kit`.

### Let your agent install it

Paste this into Grok Bot, Claude Code, Codex, Cursor or any other agent with access to your project:

```text
Set up Software Factory in this repository: https://github.com/cyog941/software-factory-kit

1. Check that Node.js 20 or newer and git are installed.
2. Run: npx --yes github:cyog941/software-factory-kit demo
   Show me its output. It works in a temporary folder and needs no API keys.
   If npm answers EALLOWGIT, add --allow-git=all after --yes in every command here.
   If it still fails, clone the repository outside of this project, run
   "npm ci", "npm run build" and "npm link" there, and use the command "sfactory" instead.
3. Ask me where work comes from (local specs, GitHub, Linear or Jira), which coding agents
   I use and which budget tier fits (bootstrap, pro or full).
4. Run: npx --yes github:cyog941/software-factory-kit init --plan --autonomy 1
   Add --tracker, --tracker-project, --harness and --tier according to my answers.
   Show me the list, then run the same command with --yes instead of --plan.
5. Run: npx --yes github:cyog941/software-factory-kit doctor
   Explain every WARN and FAIL in one sentence, with the fix.
6. Show me which files were added. Do not commit them, do not start a factory run and do not
   raise the autonomy level unless I ask for it.
```

### Install from source

```bash
git clone https://github.com/cyog941/software-factory-kit.git
cd software-factory-kit
npm ci
npm run build
npm link
```

Now `sfactory init` and `sfactory demo` work in every project.

### Keep the setup from drifting

Add one line to the workflow that checks your pull requests, after the checkout:

```yaml
      - run: npx --yes github:cyog941/software-factory-kit doctor --ci
```

It fails when a gate only exists on paper: a check in `factory.yaml` without a script, a check that CI never enforces, an `AGENTS.md` that names commands or files that are gone. Every PASS names the file and line that proves it. [What it checks](docs/configuration.md#is-the-repository-ready).

### Your first real item

```bash
sfactory doctor            # is everything ready?
sfactory run --dry-run     # what would happen? nothing is started or changed
sfactory run --once        # take one item through the line
```

Work is a Markdown file in `specs/inbox/`. `init` leaves an example there, marked as a draft. Or mark an issue in your tracker with the label `factory:ready`.

## Use it with Grok Bot

Run the same factory with a team of manager bots. The lead coordinates the work. The team hands coding, independent review and testing to coding agents, for example through T3 Code.

Follow the [Grok Bot guide](docs/grok-bot.md) or start with the [team pack](templates/grok-bot/).

## How it works

```mermaid
flowchart TB
    plan[Plan] --> build["Build, then run your checks"]
    build --> review["Review by another<br/>model family"]
    review -- pass --> visual["Visual check<br/>for UI work"]
    visual -- pass --> approve["You approve"]
    approve --> ship["Merge and learn"]
    review -- "AI SAID NO" --> fix["Fix, then run<br/>your checks"]
    visual -- no --> fix
    fix --> review
    ship -. "weekly retro: at most 3 proposals" .-> plan

    classDef active fill:#F59E0B,stroke:#F59E0B,color:#0D1117
    classDef reject fill:#EF4444,stroke:#EF4444,color:#0D1117
    classDef done fill:#10B981,stroke:#10B981,color:#0D1117
    class plan,build,fix active
    class review,visual reject
    class approve,ship done
```

The loop always ends. Each item gets one full review and at most two follow-ups, and 12 agent calls in total. If that is not enough, the item stops as `blocked` with the reason written down, and you decide.

## The 4 Acts

### Act 1: Plan

A spec says what should be true afterwards, not how to build it. An architect reads it and writes a short plan. The bundled `dessa-software` skill asks the uncomfortable question first: what breaks if we never build this?

### Act 2: Build

The builder works in its own git worktree, on its own branch. When it says "done", the factory does not believe it. It runs your tests itself, on that commit. Then a reviewer from another model family gets the spec and the change, and answers `PASS`, `REVISE` or `BLOCKED` with evidence. An unclear answer never counts as approval.

### Act 3: Approve

User interface work is judged from captured screens. You get a receipt with the commit, the checks, every review and every finding. Then you decide:

```bash
sfactory run --item retry-failed-save --approve
```

This only works for a person at a terminal. Agents and scripts cannot approve. If the branch changed after the review, the approval does not apply and the new commit goes back to review.

### Act 4: Ship & Learn

The merge is always a merge commit, so one `git revert` undoes it, and the receipt contains the exact command. The pull request itself stays short: what changed, why, and the evidence for that commit. Model names, signatures and review histories stay out of it and in the local receipt. Once a week, `sfactory retro` shows what broke, what reviewers keep finding and what could be removed.

## See the AI say no

This is the unedited output of `sfactory demo`. The agents are scripted, so it runs without accounts. Everything else is real: the git repository, the worktree, the commits, the tests and the bug.

```text
  SOFTWARE FACTORY · YOUR FIRST LINE
  Scripted agents, no API keys. The git commits, worktree and test runs are real.

  PLAN      Retry a failed save
            3 acceptance checks, isolated worktree, branch factory/retry-failed-save

  BUILD     860f0eb feat: retry a failed save
            scripted-builder, family "north"
            project tests   2 passed, 0 failed

  REVIEW     AI SAID NO 
            scripted-reviewer, family "south", on 860f0eb
            its own tests   1 passed, 1 failed
            blocker: A lost response creates a duplicate record (save-form.js:4)
            one save with one lost response: expected 1 stored record, found 2

  FIX       46c2406 fix: reuse one request id across retries
            scripted-builder, family "north"
            project tests   3 passed, 0 failed (the finding is now a regression test)

  REVIEW    PASS
            scripted-reviewer, family "south", on 46c2406
            its own tests   2 passed, 0 failed

  READY     ready_for_approval
            reviews 2 of 3, agent calls 5 of 12, 35 changed lines
            Nothing was merged. That decision is yours.


  Try it on your own project: sfactory init
```

The builder's own tests passed. The bug was still there: when the response to a save is lost, the retry stores the same form twice. The reviewer wrote a test for the case that the builder had skipped. The commit hashes differ on every run. Add `--keep` to look at the project afterwards.

## Autonomy levels

You choose how much the factory may do alone. The default is 1.

| Level | Name | What it may do | Who merges |
|:---:|---|---|---|
| 0 | Observe | Plan only. Nothing changes | Nobody |
| **1** | **Guided** | Build and review on your machine | You, every time |
| 2 | Assisted | Also open pull requests | You, every time |
| 3 | Autonomous | Also merge green changes that passed every gate | You, for yellow and red |
| 4 | Managed factory | Also merge yellow changes that passed every gate | You, for red |

The lane comes from the files that really changed, not only from the title:

- 🟢 **Green:** documentation only, or at most 50 changed lines without a dependency change.
- 🟡 **Yellow:** everything else.
- 🔴 **Red:** money, login, permissions, security, migrations, CI workflows and the factory's own settings. **Red always needs you, at every level.**

Stay at level 1 until several items in a row passed and nothing had to be reverted.

## Budget tiers

| | Bootstrap | Pro | Full |
|---|---|---|---|
| **For** | One developer | An active developer or a small team | Continuous delivery |
| **Model families** | Two | Two or three | Three or more |
| **Major UI work** | Needs your approval | Follows the autonomy level | Follows the autonomy level |

Skills and code never name a model. They ask for a **slot**, and one file says who fills it. The factory tries the candidates from left to right and skips every model that your agents cannot run, whose plan is used up, or whose family already wrote part of the change.

| Slot | Bootstrap | Pro | Full |
|---|---|---|---|
| `bulk-coder` | DeepSeek V4.1 Flash (high) → Gemini 4 Hydrogen (medium) → Claude Sonnet 5.5 (medium) | DeepSeek V4.1 Flash (high) → Gemini 4 Hydrogen (medium) → Claude Sonnet 5.5 (medium) | DeepSeek V4.1 Flash (high) → Gemini 4 Hydrogen (medium) → Claude Sonnet 5.5 (medium) |
| `general-coder` | Claude Sonnet 5.5 (medium) | Claude Opus 5.5 (medium) → Gemini 4 Neon (high) → GPT-6.3 Astra (medium) | Claude Opus 5.5 (medium) → Gemini 4 Neon (high) → GPT-6.3 Astra (medium) |
| `high-stakes-coder` | Claude Sonnet 5.5 (high) + **you** | GPT-6.3 Astra (high) | Claude Fable 5.2 (high) → GPT-6.3 Astra (high) |
| `ui-coder` | Claude Sonnet 5.5 (medium) | Claude Opus 5.5 (medium) | Claude Opus 5.5 (medium) |
| `ui-architect` | Claude Sonnet 5.5 (high) + **you** | GPT-6.3 Astra (high) → Claude Opus 5.5 (high) | Claude Fable 5.2 (high) → GPT-6.3 Astra (high) |
| `cross-family-reviewer` | Gemini 4 Neon (high) → DeepSeek V4.1 Flash (high) | Gemini 4 Neon (xhigh) → GPT-6.3 Astra (high) | Gemini 4 Neon (xhigh) → Claude Opus 5.5 (high) → GPT-6.3 Astra (high) → Claude Fable 5.2 (high) |
| `architect` | Claude Sonnet 5.5 (high) | GPT-6.3 Astra (high) | Gemini 4 Neon (xhigh) → GPT-6.3 Astra (high) |
| `visual-qa` | Gemini 4 Neon (high) | Gemini 4 Neon (high) | Gemini 4 Carbon (high) → Gemini 4 Neon (high) |

<sub>The reasoning effort is in brackets. "+ **you**" means that a person must approve, whatever the autonomy level. High-stakes work is red, so it needs you in every tier.</sub>

> [!IMPORTANT]
> **These are dated recommendations, verified on 2026-12-17. Re-verify them before you rely on them.** Models, access and prices change. The source is [`presets/models/2026-12.yaml`](presets/models/2026-12.yaml). `init` copies it into your project as `models.yaml`, and it stays pinned there until you edit it. [Change a model](docs/models.md).

**Pacing.** A plan that reached 80% of its allowance gets no new work, so that some is left for your own sessions. No provider reports this number in a common way, so you record it: `sfactory budget --set claude=45`. The factory never guesses it.

## The 7 safety rules

1. **Every change has an owner and a deadline.** An item is claimed before work starts, each agent call has a time limit, and the retro lists everything untouched for 48 hours.
2. **Only the release role merges.** Builders and reviewers are told never to push or merge. The release step is the only code that does.
3. **The builder cannot grade its own work.** The reviewer comes from another model family. If none is available, the work does not start.
4. **Test with safe data.** Use isolated environments and invented people. A worktree separates files. It does not separate databases, ports or accounts, so that part is up to your project.
5. **Every change has a way back.** Merge commits only, never a force push, and the undo command is in the receipt.
6. **Evidence must match the candidate.** Checks, review and approval belong to one commit. One more commit makes all of them stale.
7. **Greater risk needs greater approval.** Red changes always need a person.

The line enforces rules 2, 3, 5, 6 and 7 for everything that goes through it. An agent that holds your git credentials could still go around it, so protect your base branch on the server too. [SECURITY.md](SECURITY.md) has the threat model, including prompt injection.

## The eight skills

They work in any agent that reads `SKILL.md` files, with or without the command line tool.

| Skill | Use it to |
|---|---|
| [`software-factory`](skills/software-factory/SKILL.md) | Run the whole line, or find out which skill you need |
| [`ship`](skills/ship/SKILL.md) | Turn an issue, a spec or a screenshot into a reviewed change |
| [`gauntlet-mini`](skills/gauntlet-mini/SKILL.md) | Run several workers and independent critics with a budget and an end |
| [`dessa`](skills/dessa/SKILL.md) | Decide what to delete before you build, buy or automate |
| [`dessa-software`](skills/dessa-software/SKILL.md) | Do the same for features and code, with a first-time-user test |
| [`visual-review`](skills/visual-review/SKILL.md) | Write a design brief, capture the screens, get an independent judgment |
| [`demo-video`](skills/demo-video/SKILL.md) | Record a short walkthrough that is tied to one commit |
| [`factory-retro`](skills/factory-retro/SKILL.md) | Learn from failures, and prune rules that do not earn their place |

DESSA stands for Delete, Edit the requirements, Simplify, Speed up, Automate. In that order.

`sfactory install` links them into your agents. `sfactory install --scope user` does it for all your projects.

## The visual and video gate

Green tests do not show whether a person can use a screen. A change that touches the interface therefore passes one more station:

1. **Capture.** A Playwright script walks through the changed flow at desktop and phone size. It saves every step and notes measurements such as overflow and missing labels.
2. **Judge.** An independent model looks at the complete set and answers `PASS`, `REVISE` or `BLOCKED`. Missing evidence is never a pass.
3. **Show.** Major interface work also gets a short MP4 with captions and the commit in the corner, so that someone who does not read code can decide.

The scripts also work alone:

```bash
node skills/visual-review/scripts/capture.mjs --url http://localhost:3000 --path /pricing --out evidence
node skills/demo-video/scripts/record.mjs --url http://localhost:3000 --flow flow.mjs --out evidence
```

They need [Playwright](https://playwright.dev) in your project, and [ffmpeg](https://ffmpeg.org) for MP4 files. Without an independent visual reviewer, the item waits for your eyes.

## It improves itself by getting smaller

Most agent setups collect rules until nobody reads them. `sfactory retro` works against that:

```text
Factory retrospective, 2026-12-10 to 2026-12-17

                             LAST 7 DAYS  7 DAYS BEFORE  CHANGE
  Shipped                    0            0              no change
  Time to land (median)      n/a          n/a            n/a
  Time to land (average)     n/a          n/a            n/a
  Runs that needed a repair  n/a          n/a            n/a

  Merged pull requests                0
  Break rate                          unknown (0 reverted, 0 fixed forward)
  Recovery time (median)              unknown
  Oversized changes (over 400 lines)  0
  Items completed / blocked           0 / 0
  First review passed                 0% (2 reviews)
  Deployment frequency                unknown (no deployment data is connected)

Proposals
  None. Nothing in this period justifies a change to the process.
```

This is a real report about the demo above. One rejected change is an anecdote, so it proposes nothing.

- **Speed, week over week.** What shipped, how long it took from the start of a run to the merge, and how many runs a reviewer sent back. `sfactory report` turns it into one self-contained HTML page.
- **At most three proposals**, each with evidence. "None" is a good result.
- **Tests and deletions first.** The command never proposes another written rule.
- **Failure memory.** `.factory/failure-modes.md` counts what reviewers keep finding. When the same mistake appears in a second item, the retro asks for an automated check.
- **No data is "unknown", never zero.**

## Compatibility

Every agent works with every source of work.

Manager apps such as [Grok Bot](docs/grok-bot.md) can use the skills, the factory command or T3 Code through its command line or MCP server.

| | Local specs | GitHub Issues | Linear | Jira Cloud |
|---|:---:|:---:|:---:|:---:|
| **Claude Code** | ✅ | ✅ | ✅ | ✅ |
| **Codex** | ✅ | ✅ | ✅ | ✅ |
| **Antigravity** | ✅ | ✅ | ✅ | ✅ |
| **T3 Code** | ✅ | ✅ | ✅ | ✅ |
| **DeepSeek Harness** | 🧪 | 🧪 | 🧪 | 🧪 |
| **Cursor** | 🧪 | 🧪 | 🧪 | 🧪 |
| **Any other agent** (skill-only mode) | ✅ | ✅ | ✅ | ✅ |

✅ implemented and covered by automated tests · 🧪 experimental

> [!NOTE]
> The tests simulate the agents and the trackers. They do not call the real services. If something behaves differently for you, [tell us](https://github.com/cyog941/software-factory-kit/issues/new/choose).

- **DeepSeek Harness** has no documented flag for model or read-only mode. It uses its own configured model, and the factory rejects a review if the reviewer edited files.
- **Cursor** flags are not confirmed against a live installation, and the preset has no model for it. [Add one](docs/models.md#use-cursor).
- **Skill-only mode** starts nothing. It writes each prompt to a file, you give it to any agent, and the factory picks up the answer.

| Source | Connect it with |
|---|---|
| Local specs | Nothing. Markdown files in `specs/` |
| GitHub Issues | `gh auth login`, or `GITHUB_TOKEN` |
| Linear | `LINEAR_API_KEY` and the team key |
| Jira Cloud | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN` and the project key |

`init` recognizes Node.js, TypeScript, Next.js, Python, Go, Rust, Expo, React Native, Flutter, iOS, Android, command line tools and monorepos. For any other stack, name your test commands in `factory.yaml`. [All settings](docs/configuration.md).

## Commands

| Command | What it does | Useful options |
|---|---|---|
| `sfactory init` | Set up the factory in this project | `--yes` `--plan` `--tracker` `--harness` `--tier` `--autonomy` `--allow-external` |
| `sfactory install` | Link the skills into your agents | `--all` `--scope user` `--copy` |
| `sfactory doctor` | Check the setup and how ready the repository is | `--online` `--json` `--ci` |
| `sfactory run` | Take ready work through the line | `--once` `--dry-run` `--item <id>` `--approve` |
| `sfactory status` | Show the queue, items, reviews, speed and budget | `--json` |
| `sfactory budget` | Show or record how much of each plan is used | `--set claude=45` |
| `sfactory demo` | Watch a complete line, no API keys needed | `--keep` |
| `sfactory retro` | Speed week over week, a scorecard and at most three proposals | `--since 2w` `--json` `--html` |
| `sfactory report` | The same as one HTML file to share | `--since 2w` `--html week.html` |

`sfactory <command> --help` lists every option.

## FAQ

<details>
<summary><b>Do I need API keys?</b></summary>

No. The factory starts the agents you are already signed in to. Only Linear and Jira need a token, and it is read from the environment, never from a file.
</details>

<details>
<summary><b>Do I need two subscriptions?</b></summary>

You need agents from two model families, because a model shares its blind spots with its relatives. A new chat with the same model is not independent. With only one family, the factory does not start work that nobody may review. You can still use the skills, the demo and level 0.
</details>

<details>
<summary><b>Can it push or merge without asking me?</b></summary>

Not with the default settings. Level 1 stays on your machine. Level 2 pushes branches and opens pull requests. Only levels 3 and 4 merge, within the lanes described above, and never red changes.
</details>

<details>
<summary><b>Does the demo use real AI?</b></summary>

No. The two agents are scripted, so that it is free and gives the same result everywhere. The verdict is not scripted: it follows from a test that really fails and later really passes.
</details>

<details>
<summary><b>How is this different from asking my agent to review its own code?</b></summary>

The reviewer comes from another family, sees the spec and one fixed commit, and has to show evidence. The factory checks the tests itself, and its state machine refuses approval without a passing verdict for that exact commit.
</details>

<details>
<summary><b>What does it send, and where?</b></summary>

There is no telemetry and no hosted service. The command talks to the tracker you configured, and to GitHub when it may open pull requests. Your agents talk to their own providers, as they always do.
</details>

<details>
<summary><b>Can it run all night?</b></summary>

Yes, at levels 3 and 4: set `tracker.poll_seconds` in `factory.yaml` and start `sfactory run`. Items that need you wait in `sfactory status`.
</details>

<details>
<summary><b>How do I remove it?</b></summary>

Delete `factory.yaml`, `models.yaml`, `FACTORY.md`, `specs/` and `.factory/`, the marked block in `AGENTS.md`, and the eight skill folders in your agents' `skills` folders. Then run `git worktree prune`.
</details>

## Contributing

The most useful contributions are small: a report from a real agent or tracker, a new adapter, or a rule that can be deleted. [CONTRIBUTING.md](CONTRIBUTING.md) shows where each of them goes.

- [Report a bug or ask for an integration](https://github.com/cyog941/software-factory-kit/issues/new/choose)
- [Report a vulnerability privately](SECURITY.md)
- [Changelog](CHANGELOG.md) · [Code of Conduct](CODE_OF_CONDUCT.md)

<div align="center">
<br>

**Did the AI say no to something that would have reached your users?**<br>
⭐ [Star the repository](https://github.com/cyog941/software-factory-kit) so that the next person finds it.

<sub>[MIT License](LICENSE) · Copyright (c) 2026 cyog941 and Software Factory Kit contributors</sub>

</div>
