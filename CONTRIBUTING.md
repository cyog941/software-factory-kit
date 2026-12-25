# Contributing

Thank you for helping. Small changes are the easiest to review and the fastest to merge.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Found a vulnerability? Please [report it privately](SECURITY.md), not in an issue.

## What helps most

1. **Reports from real use.** The automated tests simulate every agent and tracker. If one behaves differently in reality, the exact command and its output are worth a lot.
2. **Adapters** for another agent or tracker.
3. **Deletions.** A rule, an option or a paragraph that nobody needs.

Please open an issue before you start something large, so that nobody builds the wrong thing.

## Set up

You need Node.js 20 or newer and git. No accounts, no API keys.

```bash
git clone https://github.com/cyog941/software-factory-kit.git
cd software-factory-kit
npm ci
npm run build
node dist/cli.js demo
```

Before you open a pull request, run what the CI runs:

```bash
npm run typecheck
npm run lint
npm test
npm run build
node dist/cli.js doctor --ci
node dist/cli.js demo
```

## Find your way

| Folder | Content |
|---|---|
| `src/commands/` | One file for each command |
| `src/core/` | The line itself: states, routing, limits, verdicts, merge |
| `src/harnesses/` | How agents are started |
| `src/trackers/` | Where work comes from |
| `src/installer/` | Linking skills into agents |
| `skills/` | The eight bundled skills |
| `presets/models/` | The only place that names models |
| `templates/` | The files that `sfactory init` writes |
| `tests/` | Tests, without any network access |

## Add an agent

1. Add its id to `HARNESSES` in `src/config/factory-schema.ts`, and its provider to `PROVIDERS` in `src/config/models-schema.ts`.
2. Describe it in `src/detect/harnesses.ts`: the command, the folder that shows it is installed, and its skill folders.
3. Add a driver in `src/harnesses/standalone.ts`. It builds the argument list and reads the answer.
4. Test the exact arguments and at least one failure in `tests/harnesses.test.ts`.
5. Name the version of the agent you tried it with in the pull request.

A driver must not switch off the agent's own permission checks. Reviewers run read-only whenever the agent offers it.

## Add a tracker

1. Implement `TrackerAdapter` from `src/trackers/types.ts`. Your `claim` must return `false` when somebody else took the item.
2. Register it in `TRACKERS` and the schema in `src/config/factory-schema.ts`, in `src/trackers/index.ts` and in `src/commands/init.ts`.
3. Read credentials from environment variables only, and never print them.
4. Test it with a simulated `fetch` in `tests/trackers.test.ts`, including an error from the service.

## Update the model preset

1. Add a dated file such as `presets/models/2027-03.yaml` and point `current.yaml` to it. Do not edit an older preset.
2. Use only identifiers that you confirmed with the provider, and set `verifiedAt` to that day.
3. Update the table in `docs/models.md`. A test compares it with the preset.

## Change a skill

- Keep `SKILL.md` under 1000 words. Details belong in `references/`.
- The description says **when** to use the skill and starts with "Use when".
- Name capability slots, never models or products.
- Prefer a test or a deletion over another rule. If you add a rule, show the case that it would have caught.

## Change the artwork

`assets/` contains hand-written SVG files. They use system fonts and load nothing from outside.

- `demo-hero.svg` shows real lines from `sfactory demo`. Update it when that output changes. Without animation it must show the finished run, because some viewers never animate it.
- `diagram-light.svg` and `diagram-dark.svg` differ only in their colors. Change both.

After a change to `social-preview.svg`, run `npm run assets` and look at the PNG before you commit it.

## Pull requests

- One topic for each pull request, ideally under 400 changed lines. From 401 to 800, say why it is not split.
- A bug fix comes with a test that fails without it.
- Say what you ran and what you did not check, and read every line before you send it.
- Keep the description to what changed, why, and the evidence. Do not add model names, effort levels, agent signatures, thread ids or review reports as comments.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org), for example `fix: keep the plan after a resume`.
- Add user-visible changes to `CHANGELOG.md`.
- Use invented names and data in tests, examples and screenshots.
