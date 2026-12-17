# Evaluator patterns

Pick the cheapest reliable evidence first. Add another evaluator only if it can catch a different kind of failure.

| Work | Check in this order | Typical must-haves |
|---|---|---|
| **Software** | Build, types, lint, tests. Run the flow. Compare with references. Accessibility and speed. Maintainability | Required flows work, data is saved once, no console errors, keyboard works |
| **Research** | Sources exist. Each claim traces to its source. Numbers and quotes re-checked. Questions covered. Synthesis is clear | No unsupported claim, contradictions are named |
| **Design** | Required content. Brand and system rules. Legibility and contrast. Export limits. Composition | Works at the real size, with real content |
| **Data** | Schema. Row counts reconcile. Totals, nulls and duplicates. Known sample cases. Presentation | A second person can reproduce the numbers |
| **Writing** | Facts. Required coverage. Structure and length. Audience and tone | Nothing invented, the reader knows what to do next |

Separate gathering from synthesis in research. An evaluator points out the unsupported claim and does not rewrite the report from memory.

Put a person before extended iteration when the direction is subjective. A critic may not invent a new direction.

## Result format

```text
Verdict: PASS | REVISE | BLOCKED
Criterion: <item from the rubric>
Evidence: <test output, source, capture, calculation, or exact place>
Failure: <the specific gap>
Fix: <the smallest change that satisfies the criterion>
Confidence: high | medium | low, and what would raise it
```

## Critic prompt

```text
You judge one artifact against written criteria. You did not make it.
Criteria: <must and should lists>
Artifact: <path, commit or address>
Reference: <path, or "none: judge against the criteria only">
Use it or run it before you judge it. For every criterion return the result format above.
Do not suggest work outside the criteria.
```

## Blind comparison prompt

```text
Here are two versions, A and B, for <user and purpose>. You are not told where they come from.
For each criterion: which is better, and what exactly do you see that decides it?
Then: which one would you give the user, and what is the one change that would make the other win?
```

Run it twice with the order swapped. If the answer follows the position, the difference is too small to act on.

## Signs of a weak evaluator

- It passes everything, or finds exactly one polite issue each time. Plant a known defect and see if it finds it.
- Its findings change on every run. The rubric is not observable enough.
- It asks for features. Remind it of the criteria and drop the finding.
