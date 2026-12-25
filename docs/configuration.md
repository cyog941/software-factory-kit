# Configuration

Everything the factory may do is in `factory.yaml`, in the root of your project. `sfactory init` writes it with comments. `sfactory doctor` checks it. An unknown key is an error, so a typo never passes silently.

- [The whole file](#the-whole-file)
- [Where work comes from](#where-work-comes-from)
- [How agents are started](#how-agents-are-started)
- [Checks](#checks)
- [Risk and approval](#risk-and-approval)
- [Budget and limits](#budget-and-limits)
- [Files the factory writes](#files-the-factory-writes)

## The whole file

Every key except `version` and `project.name` is optional. These are the defaults, apart from the project's own values:

```yaml
version: 1

project:
  name: my-app
  base_branch: main            # receives the merges
  stack: [node, typescript]    # information only

tracker:
  provider: local              # local, github, linear or jira
  poll_seconds: 0              # 0: process the queue, then exit

harness:
  mode: skill-only             # t3, standalone or skill-only
  enabled: []                  # claude, codex, antigravity, dsh, cursor, t3
  timeout_minutes: 45          # limit for one agent call

models:
  file: models.yaml
  tier: bootstrap              # bootstrap, pro or full

autonomy:
  level: 1                     # 0 to 4

budget:
  plan_usage_threshold: 0.80   # can be lower, never higher
  max_model_calls: 12          # for one item
  plans: {}                    # for example: claude: { window_days: 7 }

review:
  followup_reviews: 2          # can be lower, never higher

handoff:
  warn_after_turns: 6
  force_after_turns: 8

checks:
  setup: []                    # for example [[npm, ci]]
  required: {}                 # for example { test: [npm, run, test] }
  require_pr_checks: true      # false only if the repository has no CI
  timeout_minutes: 15

visual:
  enabled: auto                # auto (interface changes only), true or false
  viewports: [1440x900, 390x844] # sizes that a visual PASS needs
  video: major                 # never, major or always

learning:
  max_proposals: 3             # can be lower, never higher
```

Three more keys exist for special cases: `harness.extra_args` adds command line arguments for one agent, `harness.t3_providers` names your T3 Code provider for a model family, and `tracker.jira.jql` replaces the generated Jira query.

## Where work comes from

Credentials come from environment variables. Do not put them into `factory.yaml`.

### Local specs

A spec is a Markdown file in `specs/inbox/`:

```markdown
---
title: Keep form input when saving fails
priority: 2
---

# Keep form input when saving fails

## Outcome
A user can retry a failed save without typing anything again.

## Acceptance
- Entered values survive a failed request.
- Retrying creates exactly one record.

## Constraints
Keep the existing layout and permissions.
```

| Front matter | Meaning | Default |
|---|---|---|
| `title` | Name of the item | The first heading |
| `id` | Used in commands and branch names | The file name |
| `priority` | 1 is most urgent, 5 least | 3 |
| `status: draft` | Keeps the spec out of the line | Ready |
| `slot` | Chooses the builder slot, for example `bulk-coder` | Chosen from the text |
| `labels` | A list of words | None |

The file moves from `inbox` to `active`, and then to `completed` or `blocked`. To try a blocked item again, move it back to `inbox`.

Specs must be regular files in regular folders. For specs outside of the project, such as `../team/specs`, that includes every folder on the way from the one that both have in common. A link is an error, because it could send any file of your machine to an agent.

If the text of an item changes before its first review, the work starts over with a new plan and a new branch. After a review, put a changed scope into a new item: the reviews belong to the old text. This is the same for every tracker.

An item must be ready when it is claimed, also when you name it with `--item`. Only a blocked item can be resumed by name without the mark, and only while its request is the same. A changed request needs the mark again.

### GitHub Issues

```yaml
tracker:
  provider: github
  github: { repo: owner/name, ready_label: "factory:ready" }
```

Sign in with `gh auth login`, or set `GITHUB_TOKEN`. The factory takes open issues with the ready label and replaces it with `factory:active`, `factory:review`, `factory:blocked` or `factory:done`. A label from `p1` to `p5` sets the priority.

On a public repository, anyone can write an issue, but only people with triage rights can add a label. The label is therefore the decision to build it. Read the whole issue before you add it.

### Linear

```yaml
tracker:
  provider: linear
  linear: { team: ENG, ready_label: "factory:ready" }
```

Set `LINEAR_API_KEY`. The factory takes issues with the ready label that have not been started. It uses the states "In Review" and "Blocked" if your team has them. Other names go into `linear.states`.

### Jira Cloud

```yaml
tracker:
  provider: jira
  jira: { project: ENG, ready_label: "factory:ready" }
```

Set `JIRA_BASE_URL` (an `https` address), `JIRA_EMAIL` and `JIRA_API_TOKEN`. The factory follows your workflow and uses only transitions that Jira offers. If your states are not called "In Progress", "In Review", "Done" and "Blocked", name them in `jira.states`.

`sfactory doctor --online` contacts the tracker and reports whether the credentials work.

## How agents are started

See [T3 Code](t3-code.md) for the local command line and the MCP server for outside agents.

| Mode | What happens | Choose it when |
|---|---|---|
| `t3` | Agents run as threads in the T3 Code app, through its `t3` command | You want to watch and continue the conversations |
| `standalone` | The factory starts each agent's own command without a window | You have at least two agent commands installed |
| `skill-only` | Nothing is started. The factory writes each prompt to a file, and you give it to any agent | Your agent has no command line, or you want to see every step |

In skill-only mode the factory prints where to put the answer. Save it there and run the printed command to continue. If another model family than the suggested one did the work, add a line such as `family: google` to the answer, so that the review stays independent.

The factory never turns off an agent's own permission checks. `harness.extra_args` could. Think twice before you do that.

## Checks

```yaml
checks:
  setup: [[npm, ci]]
  required:
    typecheck: [npm, run, typecheck]
    test: [npm, run, test]
```

- Commands are lists of arguments. No shell is involved, so `&&`, pipes and variables do not work. Put those into a script.
- `setup` runs once in each new worktree. `required` runs on every candidate commit, before any review.
- Agents, receipts and trackers see the name of a check, not its command. If a command has a credential in its arguments, its value is also taken out of the output, and no agent gets permission to run that command. An agent looks the command up in `factory.yaml`, so commit that file and keep credentials in environment variables.
- After three failed builds in a row, the item is blocked.
- Without any required check, every change needs a person.
- If the base branch moved before a local merge, the checks run again on the combined result.

For interface work, the visual reviewer must leave a complete set of captures of the exact commit: at least one complete, undamaged PNG for each size in `visual.viewports`, as wide as the screen and at least as high. Without it, a `PASS` does not count and the item is blocked.

## Is the repository ready?

`sfactory doctor` looks for gates that really work, and prints `file:line` for each one it finds. A sentence that says "we test everything" proves nothing.

| Check | Passes when |
|---|---|
| `project checks` | Every command in `checks.required` runs a script that exists and does something |
| `CI` | A workflow runs commands on pull requests |
| `CI runs the checks` | Every required check runs there, directly or through a package script, and its failure fails the job |
| `drift guard` | CI runs `doctor --ci` |
| `git hooks` | Hooks run commands that exist. Without hooks, CI has to gate pull requests |
| `AGENTS.md` | The commands, links and factory files it names exist |
| `runtime state` | `.factory/` is ignored and nothing in it is committed |

On your machine a gap is a warning. With `--ci` it is a failure and the exit code is 1, except for a missing drift guard, a missing or outdated factory section in `AGENTS.md` and a missing ignore rule, which stay warnings. `--ci` skips agents, trackers and accounts. `--json` has the full list of proofs.

It reads GitHub Actions, GitLab CI, CircleCI, Azure Pipelines and Bitbucket Pipelines. A step that may fail (`continue-on-error`, `|| true`, a pipe) does not count as a gate.

## Risk and approval

| Lane | Rule |
|---|---|
| Red | The request or a changed file is about login, permissions, payments, migrations, security, secrets, CI workflows, or `factory.yaml` and `models.yaml` |
| Green | Only documentation, or at most 50 changed lines without a dependency file. Never when red applies |
| Yellow | Everything else |

The first estimate uses the words in the request. The second one uses the files that changed. It can raise an item to red, and it never takes red away. The word list is simple on purpose and errs on the side of asking you. It cannot know what is sensitive in your project, so read what you approve.

| Level | Green | Yellow | Red |
|---|---|---|---|
| 0 | Planned only | Planned only | Planned only |
| 1 | You approve | You approve | You approve |
| 2 | Pull request, you approve | Pull request, you approve | Pull request, you approve |
| 3 | Merges alone | Pull request, you approve | Pull request, you approve |
| 4 | Merges alone | Merges alone | Pull request, you approve |

Pull requests need a remote called `origin` and the [GitHub CLI](https://cli.github.com). At levels 3 and 4, the checks of the pull request must pass before the merge. When no checks are reported, the item waits. If your repository has no CI, set `checks.require_pr_checks: false`.

## Budget and limits

| Limit | Value | Can you change it? |
|---|---|---|
| Plan usage that stops new work | 80% | Lower only |
| Full reviews for one item | 1 | No |
| Follow-up reviews for one item | 2 | Lower only |
| Clutter checks for one item | 1 | No |
| Agent calls for one item | 12 | Yes |
| Turns before a fresh builder thread (T3 Code) | 8 | Yes |

Record what your provider's usage page shows:

```bash
sfactory budget --set claude=45 --set codex=20
```

The number counts for the current window. Set `reset_anchor` to any reset date of the plan, so that the window starts at the right moment:

```yaml
budget:
  plans:
    claude: { window_days: 7, reset_anchor: "2026-12-21T09:00:00Z" }
```

## Files the factory writes

| Path | Content | Commit it? |
|---|---|---|
| `factory.yaml`, `models.yaml`, `FACTORY.md` | Settings, models, the short manual | Yes |
| `AGENTS.md` | A new file, or with `sfactory install` one marked block in yours | Yes |
| `specs/` | The queue as files | Yes |
| `.factory/state.json` | State of every item | No |
| `.factory/receipts/` | What was built, who rejected it, and what proves it works | No |
| `.factory/artifacts/` | Spec, plan, verdicts and captures of each item | No |
| `.factory/worktrees/` | Checkouts of items in progress | No |
| `.factory/retros/`, `.factory/failure-modes.md` | Reports, also as HTML, and failure memory | No |
| `.factory/usage.json` | Recorded plan usage | No |

`init` only adds files, and `init --plan` lists them first. What exists stays as it is, unless you pass `--force`. Without a `.gitignore` it creates one. If yours does not mention `.factory/`, it stays as it is, and `.factory/.gitignore` keeps the runtime state out of git on your machine. Add `.factory/` to your own file to cover everyone. `init` writes only inside the project. If `models.file` or the specs folder is elsewhere on purpose, add `--allow-external`.

If the saved request or plan of an item in `.factory/artifacts/` is missing, the item is blocked before any agent starts. Mark it as ready again, and it starts over. Items of earlier versions keep their plan and reviews as long as their request is unchanged.
