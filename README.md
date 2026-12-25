<div align="center">

# Software Factory

### An AI agent team that refuses to ship bad code.

[![CI](https://github.com/cyog941/software-factory-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/cyog941/software-factory-kit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-4F5B67)](LICENSE)
[![Node.js 20 or newer](https://img.shields.io/badge/node-%3E%3D20-4F5B67)](package.json)

</div>

One coding agent builds your change. An agent **from a different model family** tries to reject it. Nothing merges until the evidence matches the exact commit, and you decide what ships.

See it happen in a temporary folder, without API keys. Then see what it would add to your project, without writing anything:

```bash
npx --yes github:cyog941/software-factory-kit demo
npx --yes github:cyog941/software-factory-kit init --plan
```

<p><img src="assets/demo-hero.svg" width="100%" alt="sfactory demo in a terminal. An agent builds a change and its tests pass. A reviewer from another model family answers REJECTED: a lost response creates a duplicate record, save-form.js line 4. The builder fixes it and adds a regression test. The second review passes. The change is ready for approval. Nothing was merged. That decision is yours."></p>

<details>
<summary>Read the full output</summary>

The two agents are scripted, so the demo is free and runs anywhere. The git repository, the commits, the tests and the bug are real, and the verdict follows from a test that really fails. Commit hashes differ on every run. Add `--keep` to look at the project afterwards.

```text
  SOFTWARE FACTORY · YOUR FIRST LINE
  Scripted agents, no API keys. The git commits, worktree and test runs are real.

  PLAN      Retry a failed save
            3 acceptance checks, isolated worktree, branch factory/retry-failed-save

  BUILD     860f0eb feat: retry a failed save
            scripted-builder, family "north"
            project tests   2 passed, 0 failed

  REVIEW     REJECTED 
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

</details>

## How it works

<p><picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/diagram-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="assets/diagram-light.svg">
  <img src="assets/diagram-light.svg" width="100%" alt="Plan, then build and run your checks, then a review by another model family. If it passes, user interface work gets a visual check. Then you approve, and the change is merged. When the review rejects the change or the visual check fails, the change is fixed, your checks run again, and it goes back to review. A weekly retro brings at most three proposals back to the plan.">
</picture></p>

- **Plan.** A spec says what should be true afterwards. An architect turns it into a short plan.
- **Build.** The builder works on its own branch, in its own git worktree. When it says "done", the factory runs your checks itself, on that commit.
- **Review.** The reviewer gets the spec and the change, and answers `PASS`, `REVISE` or `BLOCKED` with evidence. An unclear answer never counts as approval.
- **Approve.** You get a receipt with the commit, the checks and every finding. If the branch changed after the review, the approval does not apply.
- **Learn.** Merges are always merge commits, so one `git revert` undoes them. Once a week, `sfactory retro` shows what broke and proposes at most three improvements.

The loop always ends. An item gets one full review, at most two follow-ups and 12 agent calls. If that is not enough, it stops as `blocked` with the reason, and you decide.

## 60-second quick start

You need [Node.js](https://nodejs.org) 20 or newer and git. Nothing else needs installing. Run this in your project:

```bash
npx --yes github:cyog941/software-factory-kit init --yes
```

It looks at your project, asks nothing and writes safe defaults. It **only adds files**. What exists stays as it is and is listed as skipped. Use `--plan` to list every file first, or neither flag to answer a few short questions. The first start takes about a minute, because npm builds the command from source. If npm 12 or later answers `EALLOWGIT`, add `--allow-git=all` after `--yes`.

For the short command `sfactory`, used from here on, install it from source:

```bash
git clone https://github.com/cyog941/software-factory-kit.git
cd software-factory-kit
npm ci
npm run build
npm link
```

Then take a first item through the line. Work is a Markdown file in `specs/inbox/`, or an issue in your tracker with the label `factory:ready`.

```bash
sfactory doctor                       # is everything ready?
sfactory run --dry-run                # what would happen? nothing is started or changed
sfactory run --once                   # take one item through the line
sfactory run --item <id> --approve    # merge it: only a person at a terminal can
```

### Let your agent install it

<details>
<summary>Copy this prompt into Claude Code, Codex, Cursor, Grok Bot or any other agent with access to your project</summary>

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

</details>

## Proof that your gates are real

`doctor --ci` fails when a gate only exists on paper: a check without a script, a check that CI never enforces, an `AGENTS.md` that names files that are gone. For each gate it finds, it prints the file and line that proves it. The result for this repository, shortened:

```text
  PASS  CI                           runs on every pull request [.github/workflows/ci.yml:6]
  PASS  drift guard                  CI runs doctor --ci [.github/workflows/ci.yml:41]

14 passed, 0 warnings, 0 failed. Ready.
```

Add one line to your pull request workflow, after the checkout, and CI fails when the setup drifts. [What it checks](docs/configuration.md#is-the-repository-ready).

```yaml
      - run: npx --yes github:cyog941/software-factory-kit doctor --ci
```

## See whether you are getting faster

`sfactory status` and `sfactory retro` compare the last 7 days with the 7 before: what shipped, how long it took from the start of a run to the merge, and how many runs needed a repair. Missing data shows as `n/a` or "unknown", never as a guess.

The retro is there to make your process smaller. It puts tests and deletions first, never proposes another written rule, and "None" is a good result. To share a week, `sfactory report --html week.html` or `sfactory retro --html` writes one self-contained HTML page.

## You set the limits

| Level | Name | What it may do | Who merges |
|:---:|---|---|---|
| 0 | Observe | Plan only. Nothing changes | Nobody |
| **1** | **Guided** (default) | Build and review on your machine | You, every time |
| 2 | Assisted | Also open pull requests | You, every time |
| 3 | Autonomous | Also merge green changes that passed every gate | You, for yellow and red |
| 4 | Managed factory | Also merge yellow changes that passed every gate | You, for red |

The files that really changed decide the lane. **Green** is documentation, or at most 50 changed lines without a dependency change. **Red** is money, login, permissions, security, migrations, CI workflows and the factory's own settings. **Yellow** is everything else. Red always needs you, at every level.

### Seven safety rules

1. **Every change has an owner and a deadline.** Items are claimed before work starts, and each agent call has a time limit.
2. **Only the release role merges.** Builders and reviewers are told never to push or merge.
3. **The builder cannot grade its own work.** Without a reviewer from another model family, the work does not start.
4. **Test with safe data.** A worktree separates files, not databases, ports or accounts. That part is up to your project.
5. **Every change has a way back.** Merge commits only, never a force push, and the undo command is in the receipt.
6. **Evidence must match the candidate.** One more commit makes checks, review and approval stale.
7. **Greater risk needs greater approval.** Red changes always need a person.

The line enforces rules 2, 3, 5, 6 and 7 for everything that goes through it. An agent with your git credentials could still go around it, so protect your base branch on the server too. [SECURITY.md](SECURITY.md) has the threat model.

## Works with what you have

- **Agents:** Claude Code, Codex, Antigravity and [T3 Code](docs/t3-code.md). DeepSeek Harness and [Cursor](docs/models.md#use-cursor) are experimental. For any other agent, skill-only mode writes each prompt to a file and picks up the answer. A team of manager bots can run it too: [Grok Bot guide](docs/grok-bot.md), [team pack](templates/grok-bot/).
- **Work from:** local specs, [GitHub Issues](docs/configuration.md#github-issues), [Linear](docs/configuration.md#linear) and [Jira Cloud](docs/configuration.md#jira-cloud).
- **Models:** skills and code ask for a slot such as `general-coder`, and one file in your project says which model fills it. Three budget tiers (Bootstrap, Pro and Full) come with dated recommendations. [Slots, tiers and models](docs/models.md).
- **Projects:** `init` recognizes common stacks, from Node.js, Python, Go and Rust to mobile apps and monorepos. For any other, name your test commands in `factory.yaml`. [All settings](docs/configuration.md).
- **Tested with simulated services:** the automated tests do not call real agents or trackers. If something behaves differently for you, [tell us](https://github.com/cyog941/software-factory-kit/issues/new/choose).

## The eight skills

They work in any agent that reads `SKILL.md` files, with or without the command. `sfactory install` links them into your agents. DESSA stands for Delete, Edit the requirements, Simplify, Speed up, Automate. In that order.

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

The visual and video skills need [Playwright](https://playwright.dev) in your project, and [ffmpeg](https://ffmpeg.org) for MP4 files.

## Commands

Run each one as `sfactory <command>`. Add `--help` to list every option.

| Command | What it does | Useful options |
|---|---|---|
| `init` | Set up the factory in this project | `--yes` `--plan` `--tracker` `--harness` `--tier` `--autonomy` `--allow-external` |
| `install` | Link the skills into your agents | `--all` `--scope user` `--copy` |
| `doctor` | Check the setup and how ready the repository is | `--online` `--json` `--ci` |
| `run` | Take ready work through the line | `--once` `--dry-run` `--item <id>` `--approve` |
| `status` | Show the queue, items, reviews, speed and budget | `--json` |
| `budget` | Show or record how much of each plan is used | `--set claude=45` |
| `demo` | Watch a complete line, no API keys needed | `--keep` |
| `retro` | Speed week over week, a scorecard and at most three proposals | `--since 2w` `--json` `--html` |
| `report` | The same as one HTML file to share | `--since 2w` `--html week.html` |

## FAQ

**Do I need API keys?** No. The factory starts the agents you are already signed in to. Only Linear and Jira need a token, and it is read from the environment, never from a file.

**Do I need two subscriptions?** You need agents from two model families, because a model shares its blind spots with its relatives. With only one, you can still use the skills, the demo and level 0.

**Can it push or merge without asking me?** Not with the default settings. Level 1 stays on your machine. Level 2 opens pull requests. Only levels 3 and 4 merge, and never red changes.

**What does it send, and where?** There is no telemetry and no hosted service. The command talks to the tracker you configured, and to GitHub when it may open pull requests. Your agents talk to their own providers, as they always do.

**How do I remove it?** Delete `factory.yaml`, `models.yaml`, `FACTORY.md`, `specs/` and `.factory/`, the marked block in `AGENTS.md`, and the eight skill folders in your agents' `skills` folders. Then run `git worktree prune`.

## Contributing

The most useful contributions are small: a report from a real agent or tracker, a new adapter, or a rule that can be deleted. [CONTRIBUTING.md](CONTRIBUTING.md) shows where each of them goes.\
[Report a bug](https://github.com/cyog941/software-factory-kit/issues/new/choose) · [Report a vulnerability privately](SECURITY.md) · [Changelog](CHANGELOG.md) · [Code of Conduct](CODE_OF_CONDUCT.md) · [MIT License](LICENSE)
