# Agent instructions

A TypeScript command line tool (`src/`), eight portable skills (`skills/`) and the files that `sfactory init` writes (`templates/`). Node.js 20 or newer, ES modules, no build step for the skills.

## Before you finish

```bash
npm ci
npm run typecheck
npm run lint
npm test
npm run build
node dist/cli.js doctor --ci
node dist/cli.js demo
```

CI runs the same commands on Linux and Windows. `factory.yaml` lists the ones that block a change.

## Rules

- Tests use no network, no accounts and no real agents. Fakes are in `tests/helpers/fakes.ts`.
- Model names belong in `presets/models/` and nowhere else in the source.
- `init` only adds files. It never changes or deletes what is there, unless a person passes `--force`.
- Processes start from argument arrays, never through a shell.
- A user-visible change also updates `README.md`, `CHANGELOG.md` and `docs/`.
- Comment only where the code cannot say why. Pull requests follow [CONTRIBUTING.md](CONTRIBUTING.md).
