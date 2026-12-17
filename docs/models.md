# Models

Model names age quickly. Skills and code therefore ask for a **slot**, and one file says which model fills it.

- The shipped recommendations are in [`presets/models/2026-12.yaml`](../presets/models/2026-12.yaml). They were verified on 2026-12-17. **Re-verify them before you rely on them.**
- `sfactory init` copies the file into your project as `models.yaml`. Your copy never changes by itself, also not when you update the package.

## The slots

| Slot | Work |
|---|---|
| `architect` | Plans |
| `bulk-coder` | Small, repetitive changes with little risk |
| `general-coder` | Ordinary features and fixes |
| `high-stakes-coder` | Money, login, permissions, migrations, security |
| `ui-coder` | Interface implementation |
| `ui-architect` | New screens and flows |
| `cross-family-reviewer` | The independent review |
| `visual-qa` | Judging captured screens |

`overseer` is an optional ninth slot, for your own use in skills.

## How a slot gets its model

1. The candidates of your tier are tried in order, then their fallbacks.
2. A model is skipped when it does not have the role, when none of your agents can run it, or when its plan reached the usage limit.
3. For a judging slot, every family that wrote part of the change is skipped too.
4. A builder is chosen only if an independent reviewer would be left. Otherwise the next builder is tried.
5. If nobody is left, the item waits and says why.

See the result for your project, without starting anything:

```bash
sfactory run --dry-run
```

## Change a model

Edit `models.yaml` in your project. Add the model, then use its key in the tier:

```yaml
models:
  my-new-model:
    id: exact-id-from-the-provider
    name: My New Model
    family: google                      # decides who may review whom
    plan: antigravity                   # the allowance it uses
    providers: [antigravity, t3]        # who can start it
    roles: [general-coder, cross-family-reviewer]
    modalities: [text, image]
    efforts: [low, medium, high]
    defaultEffort: high
    verifiedAt: 2026-12-17              # the day you checked all of this
    fallbacks: [gemini-4-neon]
```

Then run `sfactory doctor`. It checks the file and shows who builds and who reviews.

Be honest about `family`. Two products that run on the same underlying model belong to one family, also when different companies sell them.

Change one slot at a time and compare on similar items: first reviews passed, defects found later, calls per item. A handful of items shows a direction and proves nothing.

## Adopt a newer preset

A new release may contain a newer preset. Your project keeps its pinned copy. To adopt the new one, compare both files and copy what you want. `sfactory init --force` replaces `models.yaml` completely, and also `factory.yaml` and `FACTORY.md`, so commit your changes first.

## Use Cursor

The preset has no entry for Cursor, because the models there depend on your plan. Add `cursor` to the `providers` of a model that your Cursor can run. If Cursor spells its name differently, add that too:

```yaml
    providers: [claude-code, t3, cursor]
    providerIds: { cursor: name-that-cursor-uses }
```

Cursor support is experimental. Try it with one small item first.
