# Examples

## A settings area with three parts

> "Rebuild our settings area and iterate until it is excellent."

**Fit:** good. Profile, notifications and access are independent screens on one shared layout.

- Baseline: the shared form layout and the save contract, built and approved first.
- Workers: one per screen, each owning its folder. Access changes permissions, so it uses `high-stakes-coder`.
- Checks: tests for failed save and retry, a run through each flow, captures at two widths, one critic for consistency across the three.
- Limit: 50% of the allowance, three cycles.

## A comparison of five tools

> "Research five options and make it extremely thorough."

**Fit:** light. Two gatherers with separate sets of tools, and one owner for the synthesis. One evaluator traces claims to sources. Five writers would produce five styles that someone has to reconcile.

## A button label

> "Change the label and use a gauntlet to verify it."

**Fit:** none. One agent changes the label, runs the focused test and looks at the screen.

## A working dashboard

> "Improve the quality without changing the direction."

**Fit:** good, because a baseline exists. Three audits run in parallel: keyboard and accessibility, loading speed, visual consistency. The integrator accepts proposals against the existing design system before anyone edits. Report the rejected proposals too.

## Prompt template

For Convert and Improve. Aim for 500 to 900 words. Start with one sentence on fit and list material assumptions.

```text
Outcome
Build <artifact> for <user and purpose>. Source of truth: <references>.

Must: <observable criteria>
Should: <criteria>
Polish, only with planned budget left: <criteria>
Not included: <non-goals>

Budget
<share of the allowance, or number of agents, cycles and minutes>. Ask before exceeding it.

Baseline
<Validate the existing one, or build one strong first version before fan-out.>

Workers
<objective> | owns <files or sections> | slot <capability slot> | hands in <artifact> | passes <checks>

Integration
<owner> combines the parts and runs all checks on the result.

Evaluation, in this order
1. <deterministic checks>
2. <run or use it>
3. <compare with the reference, blind>
4. <rubric, critic with fresh context>

Loop
At most <n> cycles. Return concrete failures to their owner in one batch.
Stop when must and should pass, when a cycle improves nothing, when evidence or a decision is
missing, or when the budget is spent.

Report
The result, evidence per must, changes per cycle, what is unverified, the cost by role.
```
