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

## Budget tiers

| | Bootstrap | Pro | Full |
|---|---|---|---|
| **For** | One developer | An active developer or a small team | Continuous delivery |
| **Model families** | Two | Two or three | Three or more |
| **Major UI work** | Needs your approval | Follows the autonomy level | Follows the autonomy level |

The factory tries the candidates from left to right and skips every model that your agents cannot run, whose plan is used up, or whose family already wrote part of the change.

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
> **These are dated recommendations, verified on 2026-12-17. Re-verify them before you rely on them.** Models, access and prices change. The source is [`presets/models/2026-12.yaml`](../presets/models/2026-12.yaml). `init` copies it into your project as `models.yaml`, and it stays pinned there until you edit it. [Change a model](#change-a-model).

**Pacing.** A plan that reached 80% of its allowance gets no new work, so that some is left for your own sessions. No provider reports this number in a common way, so you record it: `sfactory budget --set claude=45`. The factory never guesses it.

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
