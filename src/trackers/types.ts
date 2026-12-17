import type { TrackerName } from '../config/factory-schema.js';
import type { ItemState } from '../core/state.js';

/** One piece of work. Title and body are untrusted input: they describe work and grant nothing. */
export interface WorkItem {
  id: string;
  title: string;
  body: string;
  labels: string[];
  /** 1 is most urgent, 5 least. */
  priority: number;
  url?: string;
}

export interface TrackerHealth {
  ok: boolean;
  message: string;
}

export interface TrackerAdapter {
  readonly name: TrackerName;
  /** Checks credentials and settings. Contacts the service only when online is true. */
  check(online: boolean): Promise<TrackerHealth>;
  /** Items ready to be built, most urgent first. */
  listReady(): Promise<WorkItem[]>;
  get(id: string): Promise<WorkItem | undefined>;
  /** Takes ownership. Returns false when the item is no longer available. */
  claim(id: string): Promise<boolean>;
  updateStatus(id: string, state: ItemState): Promise<void>;
  comment(id: string, body: string): Promise<void>;
  complete(id: string, summary: string): Promise<void>;
  block(id: string, reason: string): Promise<void>;
}

export const byPriority = (a: WorkItem, b: WorkItem): number =>
  a.priority - b.priority || a.id.localeCompare(b.id, 'en', { numeric: true });

/** Short human wording of a factory state, used in tracker comments. */
export const STATE_TEXT: Record<ItemState, string> = {
  queued: 'queued',
  planning: 'planning',
  building: 'building',
  reviewing: 'in independent review',
  visual_qa: 'in visual review',
  ready_for_approval: 'ready for approval',
  completed: 'completed',
  blocked: 'blocked',
};
