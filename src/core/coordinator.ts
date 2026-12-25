import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { HARD_LIMITS, type FactoryConfig } from '../config/factory-schema.js';
import type { ModelsConfig, Slot } from '../config/models-schema.js';
import type { Context } from '../context.js';
import type { DispatchRequest, DispatchResult, HarnessAdapter, Role } from '../harnesses/types.js';
import type { TrackerAdapter, WorkItem } from '../trackers/types.js';
import { FactoryError, messageOf } from '../util/errors.js';
import { commandSecrets, redact, redactAll } from '../util/redact.js';
import { describeAutonomy, mayBuild, mayMergeAlone, mayPublish, mayRunContinuously } from './autonomy.js';
import { UsageLedger, clutterGateAvailable, handoffAdvice, nextReview, reviewsUsed } from './budget.js';
import { runChecks } from './checks.js';
import { classifyChange, classifyRequest } from './classify.js';
import { scanClutter } from './clutter.js';
import { captureProblem } from './evidence.js';
import { Git } from './git.js';
import { buildPrompt, handoffNote, planPrompt, repairPrompt, reviewPrompt, visualPrompt } from './prompts.js';
import { Publisher } from './publish.js';
import { renderPullRequestBody, renderReceipt } from './receipt.js';
import { Router, availableProviders, describeModel, describeSkipped, type ResolvedModel } from './routing.js';
import { createItem, evidenceMatches, transition, type CheckResult, type FactoryItem, type ItemState } from './state.js';
import { Store, safeName, type PendingSync } from './store.js';
import { VERDICT_JSON_SCHEMA, describeFinding, parseVerdict, type Verdict } from './verdict.js';

const MAX_FAILED_BUILDS = 3;

const LOCAL_DETAILS = 'The details are in "sfactory status" and in the receipt on the machine that runs the factory.';

/** Ends work on the current item without an error. The reason is already recorded on the item. */
class StopItem extends Error {}

function ignoreStop(error: unknown): void {
  if (!(error instanceof StopItem)) throw error;
}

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
  /** Credentials in the arguments of the configured commands. They must not appear in anything that is saved or sent. */
  private readonly secrets: readonly string[];

  constructor(options: CoordinatorOptions) {
    this.ctx = options.ctx;
    this.root = options.root;
    this.config = options.config;
    this.tracker = options.tracker;
    this.harness = options.harness;
    const { setup, required } = options.config.checks;
    this.secrets = [...setup, ...Object.values(required)].flatMap(commandSecrets);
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
    const ready = new Map((await this.tracker.listReady()).map((w) => [w.id, w]));
    const open = this.store
      .items()
      .filter((i) => i.id === id || (!['completed', 'blocked'].includes(i.state) && (i.claimed || ready.has(i.id))))
      .map((i) => {
        const work = i.claimed ? undefined : ready.get(i.id);
        return work && this.changed(i, work) ? this.newItem(work) : i;
      });
    const fresh = [...ready.values()].filter((w) => !this.store.get(w.id)).map((w) => this.newItem(w));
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
        // Level 0 changes nothing, and that includes work that a higher level left behind.
        if (mayBuild(this.level)) {
          await this.retryPendingSync();
          await this.findFinishedElsewhere();
        }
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

  /** Records a person's approval of the exact commit they were shown, then merges it. */
  async approve(id: string, by: string, sha: string): Promise<FactoryItem> {
    if (!mayBuild(this.level)) throw new FactoryError('Autonomy level 0 only plans, so nothing can be merged. Raise autonomy.level in factory.yaml first.');
    const release = this.store.lock();
    try {
      this.store.reload();
      const item = this.store.get(id);
      if (!item) throw new FactoryError(`There is no item "${id}". See "sfactory status".`);
      if (item.state !== 'ready_for_approval') throw new FactoryError(`Item ${id} is ${item.state}, so there is nothing to approve yet.`);
      if (item.headSha !== sha) {
        throw new FactoryError(`Item ${id} changed while you decided: you saw commit ${sha.slice(0, 12)}, and it is now at ${item.headSha?.slice(0, 12)}. Nothing was merged. Look at it again.`);
      }
      await this.assertCurrent(item);
      item.approval = { by, sha, at: this.ctx.now().toISOString() };
      this.store.put(item);
      await this.merge(item);
      return item;
    } finally {
      release();
    }
  }

  // --- Queue --------------------------------------------------------------------------------

  private describe(work: WorkItem) {
    const { slot, risk, uiChange } = classifyRequest(work);
    const request = digest(work);
    const { title, labels, priority, url } = work;
    return { title, labels, priority, slot, risk, uiChange, humanReview: risk === 'red', request, ...(url ? { url } : {}) };
  }

  private newItem(work: WorkItem): FactoryItem {
    return createItem({ id: work.id, ...this.describe(work) }, this.ctx.now());
  }

  private changed(item: FactoryItem, work: WorkItem): boolean {
    return this.savedDigest(item) !== digest(work);
  }

  /** Items of earlier versions have no digest. It follows from the request that was saved with them. */
  private savedDigest(item: FactoryItem): string | undefined {
    if (item.request !== undefined) return item.request;
    const body = this.store.readArtifact(item.id, 'spec.md');
    return body === undefined ? undefined : digest({ title: item.title, labels: item.labels, body });
  }

  /** Only when the request is still the one that was saved. Its plan and reviews then stay valid. */
  private restoreDigest(item: FactoryItem | undefined, work: WorkItem): void {
    if (!item || item.request !== undefined || this.changed(item, work)) return;
    item.request = digest(work);
    this.store.put(item);
  }

  private adopt(work: WorkItem): FactoryItem {
    const item = this.newItem(work);
    this.store.writeArtifact(item.id, 'spec.md', `${work.body}\n`);
    this.store.put(item);
    return item;
  }

  /**
   * Work already on the line goes first, then new work by priority. Only the chosen item is saved.
   * Everything else stays in the tracker, so taking a ready label away still takes the item back.
   */
  private async next(visited: Set<string>): Promise<FactoryItem | undefined> {
    const ready = new Map((await this.tracker.listReady()).map((w) => [w.id, w]));
    for (const work of ready.values()) this.restoreDigest(this.store.get(work.id), work);
    const waits = (i: FactoryItem): boolean => {
      const work = ready.get(i.id);
      if (i.state === 'completed' || (!i.claimed && !work)) return true;
      // Someone moved a blocked item back into the queue: that is the decision to resume it.
      if (i.state === 'blocked' && !(i.claimed && work)) return true;
      if (!mayBuild(this.level) && wasBuilt(i)) return true;
      if (!mayBuild(this.level) && i.planned) return !work || !this.outdated(i, work);
      return i.state === 'ready_for_approval' && !mayMergeAlone(this.level, i);
    };
    const rank = (i: FactoryItem): number => ({ queued: 1, ready_for_approval: 2 })[(i.blockedFrom ?? i.state) as string] ?? 0;
    const fresh = [...ready.values()].filter((w) => !this.store.get(w.id)).map((w) => this.newItem(w));
    const queue = [...this.store.items(), ...fresh]
      .filter((i) => !visited.has(i.id) && !waits(i))
      .sort((a, b) => rank(a) - rank(b) || a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id, 'en', { numeric: true }));
    for (const item of queue) {
      const work = ready.get(item.id);
      if (!this.store.get(item.id)) return this.adopt(work!);
      try {
        if (work) await this.refresh(item, work);
        return item;
      } catch (error) {
        // One item that cannot go on must not stop the others.
        if (!(error instanceof FactoryError)) throw error;
        this.say(`WARN ${error.message}`);
        visited.add(item.id);
      }
    }
    return undefined;
  }

  /**
   * Opens the item a person named. It must be marked as ready like any other, because the tracker is
   * where work is released. Resuming a blocked item by name is the one exception: that is a decision too,
   * but only about the request that was blocked. Another request needs the mark again.
   */
  private async open(id: string): Promise<FactoryItem> {
    const known = this.store.get(id);
    if (known && known.state !== 'blocked' && (known.claimed || known.state === 'completed')) return known;
    const work = await this.tracker.get(id);
    if (!work) throw new FactoryError(`${this.tracker.name} has no item "${id}".`);
    this.restoreDigest(known, work);
    const resumes = known?.state === 'blocked' && !this.changed(known, work);
    const resumed = known?.resumed !== undefined && known.resumed === digest(work);
    if (known) this.assertMayContinue(known, work);
    if (!resumes && !resumed && !(await this.isReady(work.id))) {
      throw new FactoryError(`Item ${work.id} is not marked as ready in ${this.tracker.name}, so it is not started. Mark it as ready first.`);
    }
    if (!known) return this.adopt(work);
    await this.refresh(known, work);
    if (resumes) {
      known.resumed = digest(work);
      this.store.put(known);
    }
    return known;
  }

  private async isReady(id: string): Promise<boolean> {
    return (await this.tracker.listReady()).some((w) => w.id === id);
  }

  /** True when the plan and the classification on file are not about the request as it is now. */
  private outdated(item: FactoryItem, work: WorkItem): boolean {
    return this.changed(item, work) || this.lost(item);
  }

  /** True when the saved request or plan is gone. Agents must never work from an empty one. */
  private lost(item: FactoryItem): boolean {
    const missing = (name: string): boolean => this.store.readArtifact(item.id, name) === undefined;
    return item.request === undefined || missing('spec.md') || (item.planned === true && missing('plan.md'));
  }

  private assertMayContinue(item: FactoryItem, work: WorkItem): void {
    if (!mayBuild(this.level) && wasBuilt(item)) {
      throw new FactoryError(`Item ${item.id} was started at a higher level. Autonomy level 0 only plans, so its branch, worktree and files stay as they are.`);
    }
    if (reviewsUsed(item) === 0 || !this.outdated(item, work)) return;
    if (this.lost(item)) throw new FactoryError(`Item ${item.id}: ${requeueAdvice(item)}`);
    throw new FactoryError(`Item ${item.id} was reviewed for another request than it has now. Put the new scope into a new item, or restore the old text.`);
  }

  /** Brings an unclaimed or blocked item in line with the request as it is now. */
  private async refresh(item: FactoryItem, work: WorkItem): Promise<void> {
    if (item.claimed && item.state !== 'blocked') return;
    this.assertMayContinue(item, work);
    if (this.outdated(item, work)) await this.startOver(item, work);
    else if (item.state === 'blocked') this.resume(item, work);
  }

  /** Another request needs its own classification, plan and candidate. The old branch is kept. */
  private async startOver(item: FactoryItem, work: WorkItem): Promise<void> {
    if (item.branch) this.say(`${item.id}: the request changed or its saved files are missing, so the work starts over. The earlier attempt stays on ${item.branch}.`);
    if (item.worktree && !this.harness.managesWorktrees) await this.git.removeWorktree(item.worktree);
    this.store.archiveArtifacts(item.id);
    const now = this.ctx.now();
    if (!['queued', 'planning'].includes(item.state)) {
      if (item.state !== 'blocked') transition(item, 'blocked', now, 'the request changed');
      transition(item, 'queued', now, 'the request changed');
    }
    for (const key of [
      'url', 'planned', 'branch', 'worktree', 'setupDone', 'baseSha', 'headSha', 'changedFiles', 'changedLines',
      'checks', 'visual', 'thread', 'pendingRepairs', 'waiting', 'resumed',
    ] as const) delete item[key];
    Object.assign(item, this.describe(work), { claimed: false, authorFamilies: [], builders: [], failedBuilds: 0 });
    this.store.writeArtifact(item.id, 'spec.md', `${work.body}\n`);
    this.store.put(item);
  }

  private resume(item: FactoryItem, work: WorkItem): void {
    if (reviewsUsed(item) > 0) {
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
      let merged: string | undefined;
      if (item.pr) {
        const result = await this.publisher.mergeResult(item.pr.number, item.headSha!, this.config.project.base_branch);
        if (result && 'problem' in result) {
          await this.block(item, result.problem).catch(ignoreStop);
          continue;
        }
        merged = result?.mergeSha;
      } else if (await this.git.isAncestor(item.headSha!, base)) merged = await this.git.revision(base);
      if (merged) await this.finish(item, merged, 'a person, by merging the branch');
    }
  }

  // --- The line -----------------------------------------------------------------------------

  private async process(item: FactoryItem): Promise<void> {
    this.say(`\n${item.id}: ${item.title}`);
    try {
      for (;;) {
        const active = !['ready_for_approval', 'completed', 'blocked'].includes(item.state);
        if (!mayBuild(this.level) && !['queued', 'planning', 'completed', 'blocked'].includes(item.state)) {
          this.wait(item, `paused in ${item.state}, because autonomy level ${this.level} only plans`);
        }
        if (active && item.request === undefined) {
          const work = await this.tracker.get(item.id);
          if (work) this.restoreDigest(item, work);
        }
        if (active && this.lost(item)) await this.block(item, requeueAdvice(item));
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
            if (!(await this.isCurrent(item))) {
              this.move(item, 'building', 'the branch changed after review');
              break;
            }
            await this.release(item);
            return;
          case 'completed':
          case 'blocked':
            return;
        }
      }
    } catch (error) {
      ignoreStop(error);
    } finally {
      this.store.put(item);
      this.store.writeArtifact(item.id, 'item.json', `${JSON.stringify(item, null, 2)}\n`);
    }
  }

  private async plan(item: FactoryItem): Promise<void> {
    if (mayBuild(this.level)) await this.claim(item);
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
      this.store.writeArtifact(item.id, 'plan.md', `${this.clean(answer.reply.trim())}\n`);
      item.planned = true;
      this.store.put(item);
    }
    if (!mayBuild(this.level)) {
      return this.wait(item, `planned only, because autonomy is level ${this.level}. Plan: ${path.join(this.store.paths.artifacts(item.id), 'plan.md')}`);
    }
    this.move(item, 'building');
    await this.sync(item, 'status', 'building');
  }

  private async claim(item: FactoryItem): Promise<void> {
    if (item.claimed) return;
    // The item may have been planned long ago. What counts is what the tracker reports now.
    const ready = (await this.tracker.listReady()).find((w) => w.id === item.id);
    const work = ready ?? (item.resumed !== undefined && item.resumed === item.request ? await this.tracker.get(item.id) : undefined);
    if (!work) return this.wait(item, `${this.tracker.name} does not list this item as ready any more`);
    if (this.changed(item, work)) return this.wait(item, 'the request changed since it was planned. The next run plans it again');
    if (!(await this.tracker.claim(item.id))) return this.wait(item, `${this.tracker.name} says this item is no longer available`);
    item.claimed = true;
    delete item.resumed;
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
    const checks = Object.keys(this.config.checks.required);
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
      item.worktree = await this.git.addWorktree(path.join(this.store.paths.worktrees, item.branch.replace(/^factory\//, '')), item.branch, start);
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
      item.pendingRepairs = failed.map((r) => `Check "${r.name}" fails:\n${r.output ?? ''}`);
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

    // Saved before the reviewer starts: an unusable answer, or a crash, spends this review too.
    const number = reviewsUsed(item) + 1;
    item.reviewAttempts = number;
    this.store.put(item);
    const { answer, verdict } = await this.judge(item, 'reviewer', route.model, {
      prompt: reviewPrompt(item, this.spec(item), describeChecks(item.checks!.results), allowance.kind),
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
      kind: number <= HARD_LIMITS.fullReviews ? 'full' : 'followup',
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
    // One folder for each commit, so captures of an earlier candidate are never in the way.
    const evidence = path.join(this.store.paths.artifacts(item.id), 'visual', sha.slice(0, 12));
    fs.mkdirSync(evidence, { recursive: true });
    const video = this.config.visual.video === 'always' || (this.config.visual.video === 'major' && item.slot === 'ui-architect');
    const { viewports } = this.config.visual;
    const { answer, verdict } = await this.judge(item, 'visual-reviewer', route.model, {
      prompt: visualPrompt(item, this.spec(item), evidence, viewports, video),
      resultName: `visual-${item.reviews.length}.json`,
    });
    const family = answer.family ?? route.model.family;
    if (item.authorFamilies.includes(family)) {
      return this.block(item, `The visual review came from ${family}, which also wrote the change. A reviewer from another family is required.`);
    }
    const problem = verdict.verdict === 'PASS' ? captureProblem(evidence, sha, viewports) : undefined;
    if (problem) {
      const reason = `The visual reviewer passed the change without complete captures: ${problem}. Missing evidence is never a pass.`;
      return this.block(item, `${reason} Expected in: ${evidence}`, reason);
    }
    item.visual = { sha, verdict: verdict.verdict, summary: verdict.summary, family };
    this.say(`  Visual review (${family}): ${verdict.verdict}. ${verdict.summary}`);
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
    const ownBranch = this.harness.managesWorktrees ? await this.freeBranch(`${item.branch}-${role}`) : undefined;
    const answer = await this.dispatch(item, role, model, {
      ...options,
      cwd,
      // A visual reviewer has to start the app and save captures; its edits are caught below.
      readOnly: role !== 'visual-reviewer',
      outputSchema: VERDICT_JSON_SCHEMA,
      ...(ownBranch ? { worktree: { base: item.headSha!, branch: ownBranch } } : {}),
    });
    // A judge with its own checkout could change what it tests there, and not only in the builder's.
    const own = ownBranch ? await this.git.findWorktree(ownBranch) : undefined;
    if (ownBranch && !own) return this.block(item, `The worktree of the ${role} was not found, so nothing proves which commit it judged.`);
    const edited = own !== undefined && ((await this.git.head(own)) !== item.headSha || !(await this.git.isClean(own)));
    if (edited || (await this.git.head(cwd)) !== item.headSha || (await this.git.run(['status', '--porcelain'], cwd)) !== before) {
      return this.block(item, `The ${role} changed the candidate. Judges must not edit, so its verdict does not count.`);
    }
    const parsed = parseVerdict(answer.output, answer.reply);
    const verdict = parsed && redactAll(parsed, this.ctx.env, this.distinctSecrets);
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
        item.pr = await this.publisher.publish(item, this.config.project.base_branch, renderPullRequestBody(item, this.outcome(item)));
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
      if (checks === 'none' && this.config.checks.require_pr_checks) {
        return this.wait(item, 'no checks are reported on the pull request yet. Only if this repository has no CI, set checks.require_pr_checks: false');
      }
      if (checks === 'failed') return this.wait(item, 'the pull request checks failed, so a person has to look at them');
    }
    item.approval = { by: `autonomy level ${this.level} (${item.risk} risk)`, sha: item.headSha!, at: this.ctx.now().toISOString() };
    try {
      await this.merge(item);
    } catch (error) {
      this.wait(item, messageOf(error));
    }
  }

  private async isCurrent(item: FactoryItem): Promise<boolean> {
    return evidenceMatches(item, item.branch ? await this.git.revision(`refs/heads/${item.branch}`) : undefined);
  }

  private async assertCurrent(item: FactoryItem): Promise<void> {
    if (await this.isCurrent(item)) return;
    this.move(item, 'building', 'the branch changed after review');
    this.store.put(item);
    throw new FactoryError(`The branch ${item.branch} changed after its review, so the approval does not apply. Run "sfactory run --item ${item.id}" to check and review the new commit.`);
  }

  private async merge(item: FactoryItem): Promise<void> {
    const sha = item.headSha!;
    const base = this.config.project.base_branch;
    let mergeSha: string;
    if (item.pr) {
      mergeSha = await this.publisher.merge(item.pr.number, sha, base);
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
    // Without an answer there was no review. The limit of agent calls still bounds the attempts.
    const giveBack = (): void => {
      if (role === 'reviewer') item.reviewAttempts!--;
    };
    if (item.modelCalls >= limit) {
      giveBack();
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
      // A command with a credential in it is not handed to another program, not even as a permission.
      allowedCommands: Object.values(this.config.checks.required).filter(
        (c) => commandSecrets(c).length === 0 && redact(c.join(' '), this.ctx.env, this.secrets) === c.join(' '),
      ),
      resultFile: path.join(this.store.paths.artifacts(item.id), resultName),
      timeoutMs: this.config.harness.timeout_minutes * 60_000,
    });
    if (role === 'builder' && result.threadId && item.thread) item.thread.id = result.threadId;
    if (result.status === 'manual') {
      // Nothing ran. Undo the bookkeeping so the same step continues once the answer exists.
      item.modelCalls--;
      giveBack();
      if (role === 'builder') item.builders.pop();
      this.say(`\n${result.instructions ?? ''}\n`);
      return this.wait(item, `waiting for your agent (${role})`);
    }
    this.usage.recordCall(model.plan, result.usage);
    if (result.status === 'completed') return result;
    giveBack();
    const error = result.error === undefined ? undefined : redact(result.error, this.ctx.env, this.secrets);
    if (result.status === 'needs_input') return this.wait(item, error ?? `the ${role} is waiting for an answer`);
    return this.block(item, `The ${role} could not finish: ${error ?? 'unknown error'}`, `The ${role} could not finish. ${LOCAL_DETAILS}`);
  }

  private clean(text: string): string {
    return redact(text, this.ctx.env, this.distinctSecrets);
  }

  /** An answer is prose. A plain word such as "test" would tear holes into every plan that mentions tests. */
  private get distinctSecrets(): string[] {
    return this.secrets.filter((s) => s.length >= 8 || (s.length >= 5 && /[^a-z]/i.test(s)));
  }

  private addAuthor(item: FactoryItem, family: string): void {
    if (!item.authorFamilies.includes(family)) item.authorFamilies.push(family);
  }

  private async prepare(item: FactoryItem): Promise<void> {
    if (item.setupDone) return;
    const failed = (await this.setup(item.worktree!)).find((r) => !r.passed);
    if (failed) {
      const what = `Preparing the worktree failed (${failed.name} of checks.setup)`;
      return this.block(item, `${what}: ${failed.output ?? ''}`, `${what}. ${LOCAL_DETAILS}`);
    }
    item.setupDone = true;
    this.store.put(item);
  }

  private setup(cwd: string): Promise<CheckResult[]> {
    return this.check(cwd, Object.fromEntries(this.config.checks.setup.map((c, i) => [`command ${i + 1}`, c])));
  }

  private check(cwd: string, commands = this.config.checks.required): Promise<CheckResult[]> {
    return runChecks(this.ctx.exec, commands, cwd, this.config.checks.timeout_minutes * 60_000, undefined, this.secrets);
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

  /** The Outcome section of the saved spec, if it has one. */
  private outcome(item: FactoryItem): string | undefined {
    const lines = this.spec(item).split(/\r?\n/);
    const start = lines.findIndex((l) => /^##\s+outcome\s*$/i.test(l));
    if (start < 0) return undefined;
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((l) => /^##\s/.test(l));
    const text = (end < 0 ? rest : rest.slice(0, end)).join('\n').trim();
    return text ? text.slice(0, 600) : undefined;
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

  /**
   * The full reason stays on this machine. Raw output of commands and agents can hold anything, so
   * callers that include it also give the summary that trackers and pull requests may show.
   */
  private async block(item: FactoryItem, reason: string, summary = reason): Promise<never> {
    this.move(item, 'blocked', summary);
    item.blockedReason = reason;
    this.store.put(item);
    if (summary !== reason) this.say(`  ${reason}`);
    this.saveReceipt(item);
    await this.sync(item, 'block', summary);
    throw new StopItem(reason);
  }

  /** Updates the tracker. A failed update is kept and retried; it never counts as done. */
  private async sync(item: FactoryItem, op: PendingSync['op'], value: string): Promise<void> {
    if (!item.claimed) return;
    const update: PendingSync = { id: item.id, op, value };
    const behind = this.store.pendingSync.some((p) => p.id === item.id);
    if (!behind && mayBuild(this.level)) {
      try {
        return await this.applySync(update);
      } catch (error) {
        this.say(`  WARN ${this.tracker.name} was not updated and will be retried: ${messageOf(error)}`);
      }
    }
    // Behind an earlier update of the same item, so that the tracker sees them in order.
    this.store.setPendingSync([...this.store.pendingSync, update]);
    if (behind && mayBuild(this.level)) await this.retryPendingSync();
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

/** Identifies a request and its classification. Another digest means another scope. */
function digest(work: Pick<WorkItem, 'title' | 'body' | 'labels'>): string {
  const { slot, risk, uiChange } = classifyRequest(work);
  return createHash('sha256').update(JSON.stringify([work.title, work.body.trim(), slot, risk, uiChange])).digest('hex');
}

/** Level 0 may revise its own plans, but nothing that a higher level has begun. */
const wasBuilt = (item: FactoryItem): boolean => item.claimed || item.branch !== undefined;

const requeueAdvice = (item: FactoryItem): string =>
  `The saved request or plan of this item is missing, so no agent was started. Re-queue this item: ${
    reviewsUsed(item) > 0 ? 'put its text into a new item, because the reviews of this one cannot be matched any more.' : 'mark it as ready again, and it starts over with a new plan.'
  }`;

function describeChecks(results: CheckResult[]): string {
  return results.length === 0 ? 'none are configured' : results.map((r) => `${r.name} ${r.passed ? 'passed' : 'failed'}`).join(', ');
}
