import type { FactoryItem } from './state.js';

const HOUR_MS = 3_600_000;
const WEEK_MS = 7 * 24 * HOUR_MS;

/** One week of delivery. A missing number means there is nothing to measure, which is not zero. */
export interface SpeedWeek {
  since: string;
  until: string;
  shipped: number;
  /** Hours from the start of a run to its merge. */
  medianHours?: number;
  averageHours?: number;
  /** Runs that ended in this week, shipped or blocked, after at least one review. */
  reviewedRuns: number;
  repairedRuns: number;
  /** Share of those runs that a reviewer sent back at least once. */
  repairShare?: number;
}

export interface Speed {
  current: SpeedWeek;
  previous: SpeedWeek;
}

export const median = (values: number[]): number | undefined => {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const endOf = (item: FactoryItem): number => Date.parse(item.history.at(-1)?.at ?? item.updatedAt);

/** Undefined until the item ships. Waiting in the queue does not count, waiting for a repair or a person does. */
export function hoursToLand(item: FactoryItem): number | undefined {
  if (item.state !== 'completed') return undefined;
  const hours = (endOf(item) - Date.parse(item.history.find((h) => h.from === 'queued')?.at ?? item.createdAt)) / HOUR_MS;
  return Number.isFinite(hours) ? Math.max(0, hours) : undefined;
}

/** How often a reviewer, or the visual reviewer, sent the item back. */
export const repairsOf = (item: FactoryItem): number =>
  item.reviews.filter((r) => r.verdict === 'REVISE').length + item.history.filter((h) => h.from === 'visual_qa' && h.to === 'building').length;

function week(items: FactoryItem[], since: number, until: number, last: boolean): SpeedWeek {
  const ended = items.filter((item) => {
    const at = endOf(item);
    return ['completed', 'blocked'].includes(item.state) && at >= since && (last ? at <= until : at < until);
  });
  const shipped = ended.filter((item) => item.state === 'completed');
  const hours = shipped.flatMap((item) => hoursToLand(item) ?? []);
  const reviewed = ended.filter((item) => item.reviews.length > 0);
  const repaired = reviewed.filter((item) => repairsOf(item) > 0);
  return {
    since: new Date(since).toISOString(),
    until: new Date(until).toISOString(),
    shipped: shipped.length,
    ...(hours.length > 0 ? { medianHours: median(hours)!, averageHours: hours.reduce((a, b) => a + b, 0) / hours.length } : {}),
    reviewedRuns: reviewed.length,
    repairedRuns: repaired.length,
    ...(reviewed.length > 0 ? { repairShare: repaired.length / reviewed.length } : {}),
  };
}

/** The last seven days against the seven days before. */
export function measureSpeed(items: FactoryItem[], now: Date): Speed {
  const end = now.getTime();
  return { current: week(items, end - WEEK_MS, end, true), previous: week(items, end - 2 * WEEK_MS, end - WEEK_MS, false) };
}

export function formatDuration(hours: number | undefined): string {
  if (hours === undefined) return 'n/a';
  if (Math.round(hours * 60) < 60) return `${Math.round(hours * 60)} min`;
  return hours < 48 ? `${hours.toFixed(1)} hours` : `${(hours / 24).toFixed(1)} days`;
}

export type Trend = 'better' | 'worse' | 'same' | 'unknown';

export interface SpeedMetric {
  name: string;
  current: string;
  previous: string;
  change: string;
  trend: Trend;
}

function compare(current: number | undefined, previous: number | undefined, format: (size: number) => string, moreIsBetter = false): Pick<SpeedMetric, 'change' | 'trend'> {
  if (current === undefined || previous === undefined) return { change: 'n/a', trend: 'unknown' };
  const delta = current - previous;
  const size = format(Math.abs(delta));
  if (size === format(0)) return { change: 'no change', trend: 'same' };
  return { change: `${delta > 0 ? '+' : '-'}${size}`, trend: delta > 0 === moreIsBetter ? 'better' : 'worse' };
}

const share = ({ repairShare, repairedRuns, reviewedRuns }: SpeedWeek): string =>
  repairShare === undefined ? 'n/a' : `${Math.round(repairShare * 100)}% (${repairedRuns} of ${reviewedRuns})`;

export function speedMetrics({ current, previous }: Speed): SpeedMetric[] {
  return [
    { name: 'Shipped', current: String(current.shipped), previous: String(previous.shipped), ...compare(current.shipped, previous.shipped, String, true) },
    { name: 'Time to land (median)', current: formatDuration(current.medianHours), previous: formatDuration(previous.medianHours), ...compare(current.medianHours, previous.medianHours, formatDuration) },
    { name: 'Time to land (average)', current: formatDuration(current.averageHours), previous: formatDuration(previous.averageHours), ...compare(current.averageHours, previous.averageHours, formatDuration) },
    { name: 'Runs that needed a repair', current: share(current), previous: share(previous), ...compare(current.repairShare, previous.repairShare, (size) => `${Math.round(size * 100)} points`) },
  ];
}

export const speedRows = (speed: Speed): string[][] => [
  ['', 'LAST 7 DAYS', '7 DAYS BEFORE', 'CHANGE'],
  ...speedMetrics(speed).map((m) => [m.name, m.current, m.previous, m.change]),
];
