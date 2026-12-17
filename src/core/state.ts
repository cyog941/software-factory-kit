import { FactoryError } from '../util/errors.js';
import type { Slot } from '../config/models-schema.js';
import type { Finding } from './verdict.js';

export const ITEM_STATES = [
  'queued', 'planning', 'building', 'reviewing', 'visual_qa', 'ready_for_approval', 'completed', 'blocked',
] as const;
export type ItemState = (typeof ITEM_STATES)[number];

const TRANSITIONS: Record<ItemState, readonly ItemState[]> = {
  queued: ['planning', 'blocked'],
  planning: ['building', 'blocked'],
  building: ['reviewing', 'blocked'],
  reviewing: ['building', 'visual_qa', 'ready_for_approval', 'blocked'],
  visual_qa: ['building', 'ready_for_approval', 'blocked'],
  // Back to building when a person asks for changes or the branch moved after review.
  ready_for_approval: ['completed', 'building', 'blocked'],
  completed: [],
  // Resuming continues where the item stopped.
  blocked: ['queued', 'planning', 'building', 'reviewing', 'visual_qa'],
};

export type RiskLane = 'green' | 'yellow' | 'red';

export interface ReviewRecord {
  kind: 'full' | 'followup';
  model: string;
  family: string;
  verdict: 'PASS' | 'REVISE' | 'BLOCKED';
  /** The commit this verdict is about. It says nothing about any other commit. */
  sha: string;
  summary: string;
  findings: Finding[];
  at: string;
}

export interface CheckResult {
  name: string;
  passed: boolean;
  durationMs: number;
  /** Tail of the output, kept for failed checks. */
  output?: string;
}

export interface FactoryItem {
  id: string;
  title: string;
  url?: string;
  labels: string[];
  /** Digest of the request that was classified. Another digest means another scope. */
  request?: string;
  priority: number;
  state: ItemState;
  slot: Slot;
  risk: RiskLane;
  /** A person must approve, whatever the autonomy level. */
  humanReview: boolean;
  uiChange: boolean;
  claimed: boolean;
  /**
   * Digest of the request that a person resumed by name after it was blocked. That request, and no other,
   * may be claimed without being marked as ready.
   */
  resumed?: string;

  planned?: boolean;
  branch?: string;
  worktree?: string;
  setupDone?: boolean;
  baseSha?: string;
  headSha?: string;
  changedFiles?: string[];
  changedLines?: number;

  /** Every model family that wrote part of the candidate. */
  authorFamilies: string[];
  builders: string[];
  reviews: ReviewRecord[];
  /** Reviews that were started, saved before each dispatch so that a bad answer is never free. */
  reviewAttempts?: number;
  clutterGates: number;
  checks?: { sha: string; results: CheckResult[] };
  visual?: { sha: string; verdict: 'PASS' | 'REVISE' | 'BLOCKED' | 'NEEDS_HUMAN'; summary: string; family?: string };

  modelCalls: number;
  /** Consecutive builds whose checks failed. */
  failedBuilds: number;
  thread?: { id?: string; turns: number; family: string };
  /** One batch of repair instructions for the next build turn. */
  pendingRepairs?: string[];
  /** Why the item is waiting without being blocked (for example, no reviewer has capacity). */
  waiting?: string;
  blockedReason?: string;
  blockedFrom?: ItemState;

  pr?: { number: number; url: string };
  approval?: { by: string; sha: string; at: string };
  mergeSha?: string;

  createdAt: string;
  updatedAt: string;
  history: { from: ItemState; to: ItemState; at: string; reason?: string }[];
}

export function createItem(
  input: Pick<FactoryItem, 'id' | 'title' | 'labels' | 'priority' | 'slot' | 'risk' | 'uiChange' | 'humanReview'> & Pick<Partial<FactoryItem>, 'url' | 'request'>,
  now: Date,
): FactoryItem {
  const at = now.toISOString();
  return {
    ...input,
    state: 'queued',
    claimed: false,
    authorFamilies: [],
    builders: [],
    reviews: [],
    clutterGates: 0,
    modelCalls: 0,
    failedBuilds: 0,
    createdAt: at,
    updatedAt: at,
    history: [],
  };
}

export class InvalidTransitionError extends FactoryError {
  override name = 'InvalidTransitionError';
}

export function canTransition(from: ItemState, to: ItemState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** True when checks, review (and visual verdict, if any) all describe the given commit. */
export function evidenceMatches(item: FactoryItem, sha: string | undefined): boolean {
  const review = item.reviews.at(-1);
  return (
    sha !== undefined &&
    review?.verdict === 'PASS' &&
    review.sha === sha &&
    !item.authorFamilies.includes(review.family) &&
    item.checks?.sha === sha &&
    item.checks.results.every((r) => r.passed) &&
    (item.visual === undefined || (item.visual.sha === sha && ['PASS', 'NEEDS_HUMAN'].includes(item.visual.verdict) && !item.authorFamilies.includes(item.visual.family ?? '')))
  );
}

/** The only way an item changes state. Enforces both the graph and the evidence each state needs. */
export function transition(item: FactoryItem, to: ItemState, now: Date, reason?: string): void {
  const from = item.state;
  if (!canTransition(from, to)) throw new InvalidTransitionError(`Item ${item.id} cannot go from ${from} to ${to}.`);
  if (to === 'reviewing' && from === 'building' && !item.headSha) {
    throw new InvalidTransitionError(`Item ${item.id} has no candidate commit to review.`);
  }
  if ((to === 'ready_for_approval' || to === 'completed') && !evidenceMatches(item, item.headSha)) {
    throw new InvalidTransitionError(`Item ${item.id} has no passing, independent review and checks for its current commit.`);
  }
  if (to === 'blocked') {
    item.blockedReason = reason ?? 'No reason recorded.';
    item.blockedFrom = from;
  } else if (from === 'blocked') {
    delete item.blockedReason;
    delete item.blockedFrom;
  }
  delete item.waiting;
  item.state = to;
  item.updatedAt = now.toISOString();
  item.history.push({ from, to, at: item.updatedAt, ...(reason ? { reason } : {}) });
}
