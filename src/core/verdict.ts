import { z } from 'zod';

const text = z.string().nullish().transform((v) => v ?? undefined);

export const findingSchema = z.object({
  severity: z.enum(['blocker', 'major', 'minor']),
  title: z.string().min(1),
  /** What was observed: a failing command, an input and its wrong output, a line of code. */
  evidence: z.string().min(1),
  file: text,
  line: z.number().int().nullish().transform((v) => v ?? undefined),
  fix: text,
  /** Short reusable name for the kind of mistake, used by the retrospective. */
  category: text,
});
export type Finding = z.output<typeof findingSchema>;

export const verdictSchema = z.object({
  verdict: z.enum(['PASS', 'REVISE', 'BLOCKED']),
  reviewed_sha: z.string().regex(/^[0-9a-f]{7,64}$/i, 'use the commit SHA'),
  summary: z.string(),
  findings: z.array(findingSchema),
});
export type Verdict = z.output<typeof verdictSchema>;

const nullableString = { type: ['string', 'null'] };

/** JSON Schema given to agents. Every property is required because strict providers demand it. */
export const VERDICT_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['verdict', 'reviewed_sha', 'summary', 'findings'],
  properties: {
    verdict: { type: 'string', enum: ['PASS', 'REVISE', 'BLOCKED'] },
    reviewed_sha: { type: 'string' },
    summary: { type: 'string' },
    findings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['severity', 'title', 'evidence', 'file', 'line', 'fix', 'category'],
        properties: {
          severity: { type: 'string', enum: ['blocker', 'major', 'minor'] },
          title: { type: 'string' },
          evidence: { type: 'string' },
          file: nullableString,
          line: { type: ['integer', 'null'] },
          fix: nullableString,
          category: nullableString,
        },
      },
    },
  },
};

/** Every balanced {...} block in a reply, last first: agents put their answer at the end. */
function jsonObjects(reply: string): unknown[] {
  const found: unknown[] = [];
  for (let start = 0; start < reply.length; start++) {
    if (reply[start] !== '{') continue;
    let depth = 0;
    let inString = false;
    for (let i = start; i < reply.length; i++) {
      const char = reply[i];
      if (inString) {
        if (char === '\\') i++;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '{') depth++;
      else if (char === '}' && --depth === 0) {
        try {
          found.unshift(JSON.parse(reply.slice(start, i + 1)));
          start = i;
        } catch {
          // Not JSON; continue from the next brace.
        }
        break;
      }
    }
  }
  return found;
}

/**
 * Reads a verdict from structured output or from JSON inside a reply. Returns undefined when there
 * is no valid verdict: an unclear answer is never treated as approval.
 */
export function parseVerdict(output: unknown, reply: string): Verdict | undefined {
  for (const candidate of [output, ...jsonObjects(reply)]) {
    const parsed = verdictSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const serious = parsed.data.findings.some((f) => f.severity !== 'minor');
    // PASS with an open serious finding contradicts itself. Believe the finding.
    return parsed.data.verdict === 'PASS' && serious ? { ...parsed.data, verdict: 'REVISE' } : parsed.data;
  }
  return undefined;
}

export function describeFinding(finding: Finding): string {
  const where = finding.file ? ` (${finding.file}${finding.line ? `:${finding.line}` : ''})` : '';
  const fix = finding.fix ? ` Suggested fix: ${finding.fix}` : '';
  return `[${finding.severity}] ${finding.title}${where}. Evidence: ${finding.evidence}${fix}`;
}
