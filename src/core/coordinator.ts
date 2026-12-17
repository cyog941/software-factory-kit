import fs from 'node:fs';
import path from 'node:path';
import type { FactoryConfig } from '../config/factory-schema.js';
import type { ModelsConfig, Slot } from '../config/models-schema.js';
import type { Context } from '../context.js';
import type { DispatchRequest, DispatchResult, HarnessAdapter, Role } from '../harnesses/types.js';
import type { TrackerAdapter, WorkItem } from '../trackers/types.js';
import { FactoryError, messageOf } from '../util/errors.js';
import { describeAutonomy, mayBuild, mayMergeAlone, mayPublish, mayRunContinuously } from './autonomy.js';
import { UsageLedger, clutterGateAvailable, handoffAdvice, nextReview } from './budget.js';
import { runChecks } from './checks.js';
import { classifyChange, classifyRequest } from './classify.js';
import { scanClutter } from './clutter.js';
import { Git } from './git.js';
import { buildPrompt, handoffNote, planPrompt, repairPrompt, reviewPrompt, visualPrompt } from './prompts.js';
import { Publisher } from './publish.js';
import { renderReceipt } from './receipt.js';
import { Router, availableProviders, describeModel, describeSkipped, type ResolvedModel } from './routing.js';
import { createItem, evidenceMatches, transition, type CheckResult, type FactoryItem, type ItemState } from './state.js';
import { Store, safeName, type PendingSync } from './store.js';
import { VERDICT_JSON_SCHEMA, describeFinding, parseVerdict, type Verdict } from './verdict.js';

const MAX_FAILED_BUILDS = 3;

/** Ends work on the current item without an error. The reason is already recorded on the item. */
class StopItem extends Error {}

export interface CoordinatorOptions {
  ctx: Context;
  root: string;
  config: FactoryConfig;
  models: ModelsConfig;
  tracker: TrackerAdapter;
  harness: HarnessAdapter;
}

export interface PlanPreview {
  id: string;
  title: string;
  state: ItemState;
  slot: Slot;
  risk: string;
  builder: string;
  reviewer: string;
  outcome: string;
}

/** Takes items through the line, one at a time. All state is saved before and after every step. */
export class Coordinator {
  readonly store: Store;
  readonly usage: UsageLedger;
  private readonly ctx: Context;
  private readonly root: string;
  private readonly config: FactoryConfig;
  private readonly tracker: TrackerAdapter;
  private readonly harness: HarnessAdapter;
  private readonly router: Router;
  private readonly git: Git;
  private readonly publisher: Publisher;

  constructor(options: CoordinatorOptions) {
    this.ctx = options.ctx;
    this.root = options.root;
    this.config = options.config;
    this.tracker = options.tracker;
    this.harness = options.harness;
    this.store = new Store(options.root);
    this.usage = new UsageLedger(this.store.paths.usage, options.config.budget, options.ctx.now);
    this.router = new Router({
      models: options.models,
      tier: options.config.models.tier,
      providers: availableProviders(options.config.harness),
      isCapped: (plan) => this.usage.isCapped(plan),
    });
    this.git = new Git(options.ctx.exec, options.root);
    this.publisher = new Publisher(options.ctx.exec, this.git);
  }

  private get level(): number {
    return this.config.autonomy.level;
  }

  private say(message: string): void {
    this.ctx.out.log(message);
  }

  // --- Entry points -------------------------------------------------------------------------

  /** Shows what run would do. Reads the tracker and the saved state, and changes neither. */
  async preview(id?: string): Promise<PlanPreview[]> {
    const open = this.store.items().filter((i) => !['completed', 'blocked'].includes(i.state) || i.id === id);
    const known = new Set(this.store.items().map((i) => i.id));
    const fresh = (await this.tracker.listReady()).filter((w) => !known.has(w.id)).map((w) => this.newItem(w));
    const items = [...open, ...fresh].filter((i) => id === undefined || i.id === id);
    if (id !== undefined && items.length === 0) throw new FactoryError(`There is no open or ready item "${id}".`);
    return items.map((item) => {
      const route = this.router.resolveBuilder(item.slot, item.authorFamilies);
      const human = item.humanReview || (route.ok && route.model.humanReview);
      const alone = mayMergeAlone(this.level, { risk: item.risk, humanReview: human });
      return {
        id: item.id,
        title: item.title,
        state: item.state,
        slot: item.slot,
        risk: item.risk,
        builder: route.ok ? describeModel(route.model) : `none: ${describeSkipped(route.skipped)}`,
        reviewer: route.ok && route.reviewer ? describeModel(route.reviewer) : 'none',
        outcome: !mayBuild(this.level)
          ? 'plan only'
          : alone
            ? 'merge after every gate passes'
            : `${mayPublish(this.level) ? 'open a pull request, then ' : ''}wait for your approval`,
      };
    });
  }

  async run(options: { once?: boolean; item?: string } = {}): Promise<FactoryItem[]> {
    const release = this.store.lock();
    const touched = new Map<string, FactoryItem>();
    try {
      this.store.reload();
      const { name, summary } = describeAutonomy(this.level);
      this.say(`Autonomy level ${this.level}, ${name}: ${summary}.`);
      const poll = this.config.tracker.poll_seconds;
      const continuous = !options.once && !options.item && poll > 0 && mayRunContinuously(this.level);
      for (;;) {
        await this.retryPendingSync();
        await this.findFinishedElsewhere();
        if (options.item) {
          const item = await this.open(options.item);
          await this.process(item);
          touched.set(item.id, item);
          break;
        }
        const visited = new Set<string>();
        for (let item = await this.next(visited); item; item = await this.next(visited)) {
          visited.add(item.id);
          await this.process(item);
          touched.set(item.id, item);
          if (options.once) break;
        }
        if (!continuous) break;
        this.say(`Queue processed. Checking again in ${poll} seconds (Ctrl+C to stop).`);
        await new Promise((resolve) => setTimeout(resolve, poll * 1000));
      }
      return [...touched.values()];
    } finally {
      release();
    }
  }

  /** Records a person's approval of the exact reviewed commit, then merges it. */
  async approve(id: string, by: string): Promise<FactoryItem> {
    const release = this.store.lock();
    try {
      this.store.reload();
      const item = this.store.get(id);
      if (!item) throw new FactoryError(`There is no item "${id}". See "sfactory status".`);
      if (item.state !== 'ready_for_approval') throw new FactoryError(`Item ${id} is ${item.state}, so there is nothing to approve yet.`);
      await this.assertCurrent(item);
      item.approval = { by, sha: item.headSha!, at: this.ctx.now().toISOString() };
      this.store.put(item);
      await this.merge(item);
      return item;
    } finally {
      release();
    }
  }

  // --- Queue --------------------------------------------------------------------------------

  private newItem(work: WorkItem): FactoryItem {
    const { slot, risk, uiChange } = classifyRequest(work);
    return createItem(
      {
        id: work.id,
        title: work.title,
        labels: work.labels,
        priority: work.priority,
        slot,
        risk,
        uiChange,
        humanReview: risk === 'red',
        ...(work.url ? { url: work.url } : {}),
      },
      this.ctx.now(),
    );
  }

  private adopt(work: WorkItem): FactoryItem {
    const item = this.newItem(work);
    this.store.writeArtifact(item.id, 'spec.md', `${work.body}\n`);
    this.store.put(item);
    return item;
  }

  /** Work already on the line goes first, then new work by priority. */
  private async next(visited: Set<string>): Promise<FactoryItem | undefined> {
    const ready = await this.tracker.listReady();
    for (const work of ready) {
      const known = this.store.get(work.id);
      if (!known) this.adopt(work);
      // Someone moved a blocked item back into the queue: that is the decision to resume it.
      else if (known.state === 'blocked' && known.claimed && !visited.has(known.id)) this.resume(known, work);
    }
    const waits = (i: FactoryItem): boolean =>
      ['completed', 'blocked'].includes(i.state) ||
      (i.state === 'ready_for_approval' && !mayMergeAlone(this.level, i)) ||
      (!mayBuild(this.level) && i.planned === true);
    const rank = (i: FactoryItem): number => ({ queued: 1, ready_for_approval: 2 })[i.state as string] ?? 0;
    return this.store
      .items()
      .filter((i) => !visited.has(i.id) && !waits(i))
      .sort((a, b) => rank(a) - rank(b) || a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))[0];
  }

  private async open(id: string): Promise<FactoryItem> {
    const known = this.store.get(id);
    if (known && known.state !== 'blocked') return known;
    const work = await this.tracker.get(id);
    if (!work) throw new FactoryError(`${this.tracker.name} has no item "${id}".`);
    if (!known) return this.adopt(work);
    this.resume(known, work);
    return known;
  }

  private resume(item: FactoryItem, work: WorkItem): void {
    if (item.reviews.length > 0) {
      const allowance = nextReview(item, this.config.review.followup_reviews);
      if (!allowance.allowed) throw new FactoryError(`Item ${item.id} cannot resume. ${allowance.reason}`);
    }
    this.store.writeArtifact(item.id, 'spec.md', `${work.body}\n`);
    const from = item.blockedFrom ?? 'queued';
    item.claimed = false;
    item.failedBuilds = 0;
    transition(item, from === 'ready_for_approval' ? 'reviewing' : from, this.ctx.now(), 'resumed');
    this.store.put(item);
  }

  /** Notices merges that people made outside the factory. */
  private async findFinishedElsewhere(): Promise<void> {
    for (const item of this.store.items().filter((i) => i.state === 'ready_for_approval')) {
      const base = `refs/heads/${this.config.project.base_branch}`;
      const merged = item.pr
        ? await this.publisher.mergedSha(item.pr.number)
        : (await this.git.isAncestor(item.headSha!, base))
          ? await this.git.revision(base)
          : undefined;
      if (merged) await this.finish(item, merged, 'a person, by merging the branch');
    }
  }

  // --- The line -----------------------------------------------------------------------------

  private async process(item: FactoryItem): Promise<void> {
    this.say(`\n${item.id}: ${item.title}`);
    try {
      for (;;) {
        switch (item.state) {
          case 'queued':
            // Level 0 changes nothing, and that includes the tracker.
            if (mayBuild(this.level)) await this.claim(item);
            this.move(item, 'planning');
            break;
          case 'planning':
            await this.plan(item);
            break;
          case 'building':
            await this.build(item);
            break;
          case 'reviewing':
            await this.review(item);
            break;
          case 'visual_qa':
            await this.visualReview(item);
            break;
          case 'ready_for_approval':
            await this.release(item);
            return;
          case 'completed':
          case 'blocked':
            return;
        }
      }
    } catch (error) {
      if (error instanceof StopItem) return;
      throw error;
    } finally {
      this.store.put(item);
      this.store.writeArtifact(item.id, 'item.json', `${JSON.stringify(item, null, 2)}\n`);
    }
  }

  private async plan(item: FactoryItem): Promise<void> {
    if (!item.planned) {
      const route = this.router.resolve('architect');
      if (!route.ok) return this.wait(item, `${route.reason} ${describeSkipped(route.skipped)}`);
      const answer = await this.dispatch(item, 'architect', route.model, {
        prompt: planPrompt(item, this.spec(item)),
        cwd: this.root,
        readOnly: true,
        resultName: 'plan-answer.md',
      });
      if (!answer.reply.trim()) return this.block(item, 'The architect returned an empty plan.');
      this.store.writeArtifact(item.id, 'plan.md', `${answer.reply.trim()}\n`);
      item.planned = true;
      this.store.put(item);
    }
    if (!mayBuild(this.level)) {
      return this.wait(item, `planned only, because autonomy is level ${this.level}. Plan: ${path.join(this.store.paths.artifacts(item.id), 'plan.md')}`);
    }
    await this.claim(item);
    this.move(item, 'building');
    await this.sync(item, 'status', 'building');
  }

  private async claim(item: FactoryItem): Promise<void> {
    if (item.claimed) return;
    if (!(await this.tracker.claim(item.id))) return this.wait(item, `${this.tracker.name} says this item is no longer available`);
    item.claimed = true;
    this.store.put(item);
  }

  private async build(item: FactoryItem): Promise<void> {
    await this.claim(item);
    item.baseSha ??= await this.baseRevision();
    const existing = item.branch ? await this.git.findWorktree(item.branch) : undefined;
    if (existing) item.worktree = existing;

    // New commits since the last candidate: an interrupted build finished, or a person changed the
    // branch. Either way they become the next candidate instead of being built a second time.
    const head = existing && item.authorFamilies.length > 0 ? await this.git.head(existing) : undefined;
    const alreadyBuilt = this.harness.mode !== 'skill-only' && head !== undefined && head !== (item.headSha ?? item.baseSha);
    if (alreadyBuilt) this.say('  Found new commits on the branch. Checking them.');
    else await this.dispatchBuild(item);

    const cwd = item.worktree!;
    await this.git.commitAll(cwd, item.headSha ? `fix: address findings for ${item.id}` : `feat: ${item.title}`);
    const candidate = await this.git.head(cwd);
    if (candidate === (item.headSha ?? item.baseSha)) {
      return this.block(item, item.headSha ? 'The builder changed nothing in response to the findings.' : 'The builder produced no change.');
    }
    await this.acceptCandidate(item, candidate);
  }

  private async dispatchBuild(item: FactoryItem): Promise<void> {
    const route = this.router.resolveBuilder(item.slot, item.authorFamilies);
    if (!route.ok) return this.wait(item, `${route.reason} ${describeSkipped(route.skipped)}`);
    const { model } = route;
    if (model.humanReview) item.humanReview = true;

    const spec = this.spec(item);
    const plan = this.store.readArtifact(item.id, 'plan.md') ?? '';
    const checks = this.config.checks.required;
    const repairs = item.pendingRepairs;

    // Only harnesses that keep threads can continue one, and only with the same model family.
    let continueThread = this.harness.managesWorktrees && item.thread?.id !== undefined && item.thread.family === model.family;
    if (continueThread) {
      const advice = handoffAdvice(item.thread!.turns, this.config.handoff);
      if (advice === 'warn') this.say(`  WARN The builder thread has ${item.thread!.turns} turns. It moves to a fresh thread at ${this.config.handoff.force_after_turns}.`);
      if (advice === 'handoff') {
        this.say(`  The builder thread reached ${item.thread!.turns} turns. Handing off to a fresh thread.`);
        continueThread = false;
      }
    }
    const fresh = this.harness.managesWorktrees && !continueThread;
    const start = item.headSha ?? item.baseSha!;
    if (fresh || !item.branch) item.branch = await this.freeBranch(`factory/${safeName(item.id)}`);
    if (!this.harness.managesWorktrees) {
      item.worktree = await this.git.addWorktree(path.join(this.store.paths.worktrees, safeName(item.id)), item.branch, start);
      await this.prepare(item);
    }

    let prompt = repairs ? repairPrompt(item, repairs, checks) : buildPrompt(item, spec, plan, checks);
    if (repairs && !continueThread) prompt = `${handoffNote(item, spec, plan)}\n${prompt}`;

    // Recorded before the work starts: after a crash we must still know who may not review it.
    this.addAuthor(item, model.family);
    item.builders.push(model.key);
    if (!continueThread) item.thread = { turns: 0, family: model.family };
    item.thread!.turns++;
    this.store.put(item);
    const answer = await this.dispatch(item, 'builder', model, {
      prompt,
      cwd: item.worktree ?? this.root,
      readOnly: false,
      resultName: `build-${item.builders.length}.md`,
      ...(continueThread ? { threadId: item.thread!.id! } : fresh ? { worktree: { base: start, branch: item.branch } } : {}),
    });
    if (answer.threadId) item.thread!.id = answer.threadId;
    if (answer.family && answer.family !== model.family) {
      item.authorFamilies = item.authorFamilies.filter((f) => f !== model.family || item.builders.length > 1);
      this.addAuthor(item, answer.family);
    }
    if (fresh) {
      item.worktree = await this.git.findWorktree(item.branch);
      item.setupDone = false;
      if (!item.worktree) return this.block(item, `The harness did not create a worktree for ${item.branch}.`);
    }
    delete item.pendingRepairs;
    this.store.put(item);
  }

  /** Runs the project's own checks on the exact commit, then sends it to review or back. */
  private async acceptCandidate(item: FactoryItem, sha: string): Promise<void> {
    await this.prepare(item);
    item.headSha = sha;
    delete item.pendingRepairs;
    const { files, lines } = await this.git.changes(item.baseSha!, sha);
    item.changedFiles = files;
    item.changedLines = lines;
    const change = classifyChange(files, lines, item.risk);
    item.risk = change.risk;
    item.uiChange = change.uiChange || item.slot.startsWith('ui-');
    if (item.risk === 'red') item.humanReview = true;
    delete item.visual;

    const results = await this.check(item.worktree!);
    item.checks = { sha, results };
    this.store.writeArtifact(item.id, 'handoff.json', `${JSON.stringify(this.handoff(item), null, 2)}\n`);
    const failed = results.filter((r) => !r.passed);
    this.say(`  Candidate ${sha.slice(0, 12)}: ${files.length} files, ${lines} lines, checks ${results.length - failed.length}/${results.length} passed.`);
    if (results.length === 0) item.humanReview = true;

    if (failed.length > 0) {
      item.failedBuilds++;
      item.pendingRepairs = failed.map((r) => `Check "${r.name}" (${r.command.join(' ')}) fails:\n${r.output ?? ''}`);
      this.store.put(item);
      if (item.failedBuilds >= MAX_FAILED_BUILDS) {
        return this.block(item, `The checks failed ${item.failedBuilds} times in a row: ${failed.map((r) => r.name).join(', ')}.`);
      }
      return;
    }
    item.failedBuilds = 0;
    this.move(item, 'reviewing');
    await this.sync(item, 'status', 'reviewing');
  }

  private async review(item: FactoryItem): Promise<void> {
    await this.claim(item);
    const cwd = item.worktree!;
    if ((await this.git.head(cwd)) !== item.headSha) return this.move(item, 'building', 'the branch changed before review');
    const allowance = nextReview(item, this.config.review.followup_reviews);
    if (!allowance.allowed) return this.block(item, allowance.reason);
    const route = this.router.resolve('cross-family-reviewer', item.authorFamilies);
    if (!route.ok) return this.wait(item, `${route.reason} ${describeSkipped(route.skipped)}`);

    const number = item.reviews.length + 1;
    const { answer, verdict } = await this.judge(item, 'reviewer', route.model, {
      prompt: reviewPrompt(item, this.spec(item), describeChecks(item.checks!.results)),
      resultName: `review-${number}.json`,
    });
    const family = answer.family ?? route.model.family;
    if (item.authorFamilies.includes(family)) {
      return this.block(item, `The review came from ${family}, which also wrote the change. A reviewer from another family is required.`);
    }

    let { findings, summary } = verdict;
    let decision = verdict.verdict;
    if (clutterGateAvailable(item)) {
      item.clutterGates++;
      const diff = await this.git.run(['diff', '--unified=0', '--no-color', `${item.baseSha}...${item.headSha}`]);
      const clutter = scanClutter(diff, item.changedFiles ?? [], item.changedLines ?? 0);
      if (clutter.notes.length > 0) summary += ` Note: ${clutter.notes.join('; ')}.`;
      if (clutter.findings.length > 0) {
        findings = [...findings, ...clutter.findings];
        if (decision === 'PASS') decision = 'REVISE';
        summary += ` The clutter gate found ${clutter.findings.length} leftover(s).`;
      }
    }
    item.reviews.push({
      kind: allowance.kind,
      model: route.model.key,
      family,
      verdict: decision,
      sha: item.headSha,
      summary,
      findings,
      at: this.ctx.now().toISOString(),
    });
    this.store.writeArtifact(item.id, `verdict-${number}.json`, `${JSON.stringify(item.reviews.at(-1), null, 2)}\n`);
    this.say(`  Review ${number} (${allowance.kind}, ${family}): ${decision}. ${summary}`);

    if (decision === 'BLOCKED') return this.block(item, `The reviewer could not judge the change: ${summary}`);
    if (decision === 'REVISE') return this.sendBack(item, findings.map(describeFinding));
    const visual = this.config.visual.enabled === true || (this.config.visual.enabled === 'auto' && item.uiChange);
    if (visual) return this.move(item, 'visual_qa');
    await this.markReady(item);
  }

  private async visualReview(item: FactoryItem): Promise<void> {
    await this.claim(item);
    const sha = item.headSha!;
    const route = this.router.resolve('visual-qa', item.authorFamilies);
    if (!route.ok) {
      // Nobody independent can look at it, so a person must.
      item.visual = { sha, verdict: 'NEEDS_HUMAN', summary: 'No independent visual reviewer was available. Look at the screens before you approve.' };
      item.humanReview = true;
      return this.markReady(item);
    }
    const evidence = path.join(this.store.paths.artifacts(item.id), 'visual');
    fs.mkdirSync(evidence, { recursive: true });
    const video = this.config.visual.video === 'always' || (this.config.visual.video === 'major' && item.slot === 'ui-architect');
    const { verdict } = await this.judge(item, 'visual-reviewer', route.model, {
      prompt: visualPrompt(item, this.spec(item), evidence, video),
      resultName: `visual-${item.reviews.length}.json`,
    });
    item.visual = { sha, verdict: verdict.verdict, summary: verdict.summary };
    this.say(`  Visual review (${route.model.family}): ${verdict.verdict}. ${verdict.summary}`);
    if (verdict.verdict === 'BLOCKED') return this.block(item, `The visual reviewer could not judge the change: ${verdict.summary}`);
    if (verdict.verdict === 'REVISE') return this.sendBack(item, verdict.findings.map(describeFinding));
    await this.markReady(item);
  }

  /** Starts an independent judge and returns its verdict, or stops if the answer proves nothing. */
  private async judge(
    item: FactoryItem,
    role: Role,
    model: ResolvedModel,
    options: { prompt: string; resultName: string },
  ): Promise<{ answer: DispatchResult; verdict: Verdict }> {
    const cwd = item.worktree!;
    const before = await this.git.run(['status', '--porcelain'], cwd);
    const answer = await this.dispatch(item, role, model, {
      ...options,
      cwd,
      // A visual reviewer has to start the app and save captures; its edits are caught below.
      readOnly: role !== 'visual-reviewer',
      outputSchema: VERDICT_JSON_SCHEMA,
      ...(this.harness.managesWorktrees
        ? { worktree: { base: item.headSha!, branch: await this.freeBranch(`${item.branch}-${role}`) } }
        : {}),
    });
    if ((await this.git.head(cwd)) !== item.headSha || (await this.git.run(['status', '--porcelain'], cwd)) !== before) {
      return this.block(item, `The ${role} changed the candidate. Judges must not edit, so its verdict does not count.`);
    }
    const verdict = parseVerdict(answer.output, answer.reply);
    if (!verdict) return this.block(item, `The ${role} did not return a valid verdict. An unclear answer is not an approval.`);
    if (!item.headSha.startsWith(verdict.reviewed_sha.toLowerCase())) {
      return this.block(item, `The ${role} judged ${verdict.reviewed_sha.slice(0, 12)}, not the candidate ${item.headSha.slice(0, 12)}.`);
    }
    if (verdict.verdict === 'REVISE' && verdict.findings.length === 0) {
      return this.block(item, `The ${role} rejected the change without a single finding.`);
    }
    return { answer, verdict };
  }

  /** One repair batch, if another review would still be allowed afterwards. */
  private async sendBack(item: FactoryItem, repairs: string[]): Promise<void> {
    const allowance = nextReview(item, this.config.review.followup_reviews);
    if (!allowance.allowed) return this.block(item, `${allowance.reason} Open findings:\n${repairs.join('\n')}`);
    item.pendingRepairs = repairs;
    this.move(item, 'building', `${repairs.length} finding(s) to repair`);
  }

  private async markReady(item: FactoryItem): Promise<void> {
    this.move(item, 'ready_for_approval');
    await this.sync(item, 'status', 'ready_for_approval');
  }

  // --- Release ------------------------------------------------------------------------------

  private async release(item: FactoryItem): Promise<void> {
    const receipt = this.saveReceipt(item);
    this.say(`  Receipt: ${receipt}`);
    if (mayPublish(this.level) && (await this.publisher.hasRemote())) {
      try {
        item.pr = await this.publisher.publish(item, this.config.project.base_branch, renderReceipt(item));
        this.say(`  Pull request: ${item.pr.url}`);
      } catch (error) {
        return this.wait(item, messageOf(error));
      }
    }
    if (!mayMergeAlone(this.level, item)) {
      return this.wait(item, `needs your approval: sfactory run --item ${item.id} --approve`);
    }
    await this.assertCurrent(item);
    if (item.pr) {
      const checks = await this.publisher.checks(item.pr.number);
      if (checks === 'pending') return this.wait(item, 'the pull request checks are still running');
      if (checks === 'failed') return this.wait(item, 'the pull request checks failed, so a person has to look at them');
    }
    item.approval = { by: `autonomy level ${this.level} (${item.risk} risk)`, sha: item.headSha!, at: this.ctx.now().toISOString() };
    try {
      await this.merge(item);
    } catch (error) {
      this.wait(item, messageOf(error));
    }
  }

  private async assertCurrent(item: FactoryItem): Promise<void> {
    const head = item.branch ? await this.git.revision(`refs/heads/${item.branch}`) : undefined;
    if (evidenceMatches(item, head)) return;
    this.move(item, 'building', 'the branch changed after review');
    this.store.put(item);
    throw new FactoryError(`The branch ${item.branch} changed after its review, so the approval does not apply. Run "sfactory run --item ${item.id}" to check and review the new commit.`);
  }

  private async merge(item: FactoryItem): Promise<void> {
    const sha = item.headSha!;
    const base = this.config.project.base_branch;
    let mergeSha: string;
    if (item.pr) {
      mergeSha = await this.publisher.merge(item.pr.number, sha);
    } else {
      const baseMoved = (await this.baseRevision()) !== item.baseSha;
      mergeSha = await this.git.merge({
        base,
        sha,
        message: `Merge ${item.branch}: ${item.title}`,
        scratch: path.join(this.store.paths.worktrees, `merge-${safeName(item.id)}`),
        // The checks covered the old base. Run them again on the combined result.
        ...(baseMoved ? { verify: (cwd: string) => this.verifyMerge(cwd) } : {}),
      });
    }
    await this.finish(item, mergeSha, item.approval!.by);
  }

  private async verifyMerge(cwd: string): Promise<string | undefined> {
    const failed = [...(await this.setup(cwd)), ...(await this.check(cwd))].filter((r) => !r.passed);
    return failed.length === 0
      ? undefined
      : `${this.config.project.base_branch} moved on, and these checks fail on the merged result: ${failed.map((r) => r.name).join(', ')}. Nothing was merged.`;
  }

  private async finish(item: FactoryItem, mergeSha: string, by: string): Promise<void> {
    item.mergeSha = mergeSha;
    item.approval ??= { by, sha: item.headSha!, at: this.ctx.now().toISOString() };
    this.move(item, 'completed');
    await this.sync(item, 'complete', `Merged as ${mergeSha.slice(0, 12)}${item.pr ? ` in ${item.pr.url}` : ''}. Approved by ${item.approval.by}.`);
    this.saveReceipt(item);
    if (!this.harness.managesWorktrees && item.worktree && (await this.git.removeWorktree(item.worktree))) delete item.worktree;
    this.store.put(item);
  }

  // --- Helpers ------------------------------------------------------------------------------

  private async dispatch(
    item: FactoryItem,
    role: Role,
    model: ResolvedModel,
    options: Pick<DispatchRequest, 'prompt' | 'cwd' | 'readOnly' | 'worktree' | 'threadId' | 'outputSchema'> & { resultName: string },
  ): Promise<DispatchResult> {
    const limit = this.config.budget.max_model_calls;
    if (item.modelCalls >= limit) {
      return this.block(item, `The limit of ${limit} agent calls for one item is used up. Raise budget.max_model_calls to allow more.`);
    }
    item.modelCalls++;
    this.store.put(item);
    this.say(`  ${role}: ${describeModel(model)}`);
    const { resultName, ...request } = options;
    const result = await this.harness.dispatch({
      ...request,
      role,
      itemId: item.id,
      title: item.title,
      model,
      repoRoot: this.root,
      allowedCommands: Object.values(this.config.checks.required),
      resultFile: path.join(this.store.paths.artifacts(item.id), resultName),
      timeoutMs: this.config.harness.timeout_minutes * 60_000,
    });
    if (role === 'builder' && result.threadId && item.thread) item.thread.id = result.threadId;
    if (result.status === 'manual') {
      // Nothing ran. Undo the bookkeeping so the same step continues once the answer exists.
      item.modelCalls--;
      if (role === 'builder') item.builders.pop();
      this.say(`\n${result.instructions ?? ''}\n`);
      return this.wait(item, `waiting for your agent (${role})`);
    }
    this.usage.recordCall(model.plan, result.usage);
    if (result.status === 'needs_input') return this.wait(item, result.error ?? `the ${role} is waiting for an answer`);
    if (result.status === 'failed') return this.block(item, `The ${role} could not finish: ${result.error ?? 'unknown error'}`);
    return result;
  }

  private addAuthor(item: FactoryItem, family: string): void {
    if (!item.authorFamilies.includes(family)) item.authorFamilies.push(family);
  }

  private async prepare(item: FactoryItem): Promise<void> {
    if (item.setupDone) return;
    const failed = (await this.setup(item.worktree!)).find((r) => !r.passed);
    if (failed) return this.block(item, `Setup command "${failed.command.join(' ')}" failed: ${failed.output ?? ''}`);
    item.setupDone = true;
    this.store.put(item);
  }

  private setup(cwd: string): Promise<CheckResult[]> {
    return this.check(cwd, Object.fromEntries(this.config.checks.setup.map((c) => [c.join(' '), c])));
  }

  private check(cwd: string, commands = this.config.checks.required): Promise<CheckResult[]> {
    return runChecks(this.ctx.exec, commands, cwd, this.config.checks.timeout_minutes * 60_000);
  }

  private async baseRevision(): Promise<string> {
    const base = this.config.project.base_branch;
    const sha = await this.git.revision(`refs/heads/${base}`);
    if (!sha) throw new FactoryError(`The base branch "${base}" has no commits. Make a first commit or fix project.base_branch in factory.yaml.`);
    return sha;
  }

  private async freeBranch(name: string): Promise<string> {
    for (let i = 1; ; i++) {
      const candidate = i === 1 ? name : `${name}-${i}`;
      if (!(await this.git.revision(`refs/heads/${candidate}`))) return candidate;
    }
  }

  private spec(item: FactoryItem): string {
    return this.store.readArtifact(item.id, 'spec.md') ?? '';
  }

  private handoff(item: FactoryItem): Record<string, unknown> {
    return {
      version: 1,
      item: item.id,
      branch: item.branch,
      baseSha: item.baseSha,
      headSha: item.headSha,
      changedFiles: item.changedFiles,
      checks: item.checks?.results.map(({ name, passed }) => ({ name, passed })),
      authorFamilies: item.authorFamilies,
      turns: item.thread?.turns ?? 0,
      at: this.ctx.now().toISOString(),
    };
  }

  private saveReceipt(item: FactoryItem): string {
    const file = path.join(this.store.paths.receipts, `${safeName(item.id)}.md`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, renderReceipt(item));
    return file;
  }

  private move(item: FactoryItem, to: ItemState, reason?: string): void {
    const from = item.state;
    transition(item, to, this.ctx.now(), reason);
    this.store.put(item);
    this.say(`  ${from} → ${to}${reason ? ` (${reason})` : ''}`);
  }

  /** The item stays where it is and is tried again on the next run. */
  private wait(item: FactoryItem, reason: string): never {
    item.waiting = reason;
    item.updatedAt = this.ctx.now().toISOString();
    this.store.put(item);
    this.say(`  Waiting: ${reason}`);
    throw new StopItem(reason);
  }

  private async block(item: FactoryItem, reason: string): Promise<never> {
    this.move(item, 'blocked', reason);
    this.saveReceipt(item);
    await this.sync(item, 'block', reason);
    throw new StopItem(reason);
  }

  /** Updates the tracker. A failed update is kept and retried; it never counts as done. */
  private async sync(item: FactoryItem, op: PendingSync['op'], value: string): Promise<void> {
    if (!item.claimed) return;
    const update: PendingSync = { id: item.id, op, value };
    try {
      await this.applySync(update);
    } catch (error) {
      this.say(`  WARN ${this.tracker.name} was not updated and will be retried: ${messageOf(error)}`);
      this.store.setPendingSync([...this.store.pendingSync, update]);
    }
  }

  private applySync({ id, op, value }: PendingSync): Promise<void> {
    if (op === 'status') return this.tracker.updateStatus(id, value as ItemState);
    return this.tracker[op](id, value);
  }

  private async retryPendingSync(): Promise<void> {
    const remaining: PendingSync[] = [];
    for (const update of this.store.pendingSync) {
      // Keep the order per item: a later update must not overtake one that still fails.
      if (remaining.some((r) => r.id === update.id)) remaining.push(update);
      else await this.applySync(update).catch(() => remaining.push(update));
    }
    if (this.store.pendingSync.length > 0) this.store.setPendingSync(remaining);
    if (remaining.length > 0) this.say(`WARN ${remaining.length} update(s) to ${this.tracker.name} are still waiting.`);
  }
}

function describeChecks(results: CheckResult[]): string {
  return results.length === 0 ? 'none are configured' : results.map((r) => `${r.name} ${r.passed ? 'passed' : 'failed'}`).join(', ');
}
