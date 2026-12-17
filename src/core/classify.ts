import type { Slot } from '../config/models-schema.js';
import type { RiskLane } from './state.js';

const SENSITIVE_TEXT =
  /\b(auth(entication|orization)?|login|passwords?|permissions?|rbac|access control|oauth|jwt|payments?|billing|invoices?|refunds?|charges?|money|migrat(e|ion|ions)|data sync|synchroni[sz]ation|security|secrets?|credentials?|encrypt(ion)?)\b/i;
const SENSITIVE_PATH =
  /(^|[/_.-])(auth|login|password|permissions?|rbac|oauth|jwt|payments?|billing|invoices?|migrations?|security|secrets?|credentials?|crypto)([/_.-]|$)|\.sql$|(^|\/)\.github\/workflows\/|(^|\/)(factory|models)\.yaml$/i;
const UI_TEXT = /\b(ui|ux|screen|page|button|modal|dialog|layout|css|styles?|form|responsive|dark mode|navigation)\b/i;
const MAJOR_UI_TEXT = /\b(redesign|new (page|screen|flow|design)|design system|onboarding|landing page|dashboard)\b/i;
const UI_PATH = /\.(tsx|jsx|vue|svelte|css|scss|less|html|astro|storyboard|xib)$|(^|\/)(components|screens|pages|views)\//i;
const BULK_TEXT = /\b(rename|reformat|bulk|mechanical|codemod|boilerplate|typos?|sort imports)\b/i;
const DOC_PATH = /\.(md|mdx|txt|rst|adoc)$|(^|\/)(docs|LICENSE)(\/|$)/i;
const DEPENDENCY_PATH = /(^|\/)(package(-lock)?\.json|pnpm-lock\.yaml|yarn\.lock|requirements\.txt|pyproject\.toml|go\.(mod|sum)|Cargo\.(toml|lock)|pubspec\.yaml)$/;

/** Slots that write code; a request can ask for one with a label such as slot:bulk-coder. */
const BUILDER_SLOTS: readonly Slot[] = ['bulk-coder', 'general-coder', 'high-stakes-coder', 'ui-coder', 'ui-architect'];

export interface Classification {
  slot: Slot;
  risk: RiskLane;
  uiChange: boolean;
}

/** First estimate from the request itself. A "slot:<name>" label always wins for routing. */
export function classifyRequest(item: { title: string; body: string; labels: string[] }): Classification {
  const text = `${item.title}\n${item.body}\n${item.labels.join(' ')}`;
  const sensitive = SENSITIVE_TEXT.test(text);
  const uiChange = UI_TEXT.test(text) || MAJOR_UI_TEXT.test(text);
  const requested = BUILDER_SLOTS.find((slot) => item.labels.includes(`slot:${slot}`));
  let slot: Slot = 'general-coder';
  if (requested) slot = requested;
  else if (sensitive) slot = 'high-stakes-coder';
  else if (MAJOR_UI_TEXT.test(text)) slot = 'ui-architect';
  else if (UI_TEXT.test(`${item.title} ${item.labels.join(' ')}`)) slot = 'ui-coder';
  else if (BULK_TEXT.test(item.title)) slot = 'bulk-coder';
  return { slot, risk: sensitive || slot === 'high-stakes-coder' ? 'red' : 'yellow', uiChange: uiChange || slot.startsWith('ui-') };
}

/** Second look at what actually changed. Sensitive files raise the risk; they never lower it. */
export function classifyChange(files: string[], changedLines: number, requestRisk: RiskLane): { risk: RiskLane; uiChange: boolean } {
  const uiChange = files.some((f) => UI_PATH.test(f));
  if (requestRisk === 'red' || files.some((f) => SENSITIVE_PATH.test(f))) return { risk: 'red', uiChange };
  const docsOnly = files.length > 0 && files.every((f) => DOC_PATH.test(f));
  const small = changedLines <= 50 && !files.some((f) => DEPENDENCY_PATH.test(f));
  return { risk: docsOnly || small ? 'green' : 'yellow', uiChange };
}
