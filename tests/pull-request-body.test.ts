import { describe, expect, it } from 'vitest';
import { renderPullRequestBody, renderReceipt } from '../src/core/receipt.js';
import { scanClutter } from '../src/core/clutter.js';
import { createItem, type FactoryItem } from '../src/core/state.js';

function reviewed(): FactoryItem {
  const item = createItem(
    { id: 'a', title: 'Retry a failed save', labels: [], priority: 1, slot: 'general-coder', risk: 'yellow', uiChange: false, humanReview: false, url: 'https://example.invalid/issues/1' },
    new Date('2026-12-23T00:00:00Z'),
  );
  item.headSha = 'a'.repeat(40);
  item.baseSha = 'b'.repeat(40);
  item.changedFiles = ['src/save.ts'];
  item.changedLines = 42;
  item.authorFamilies = ['north'];
  item.checks = { sha: item.headSha, results: [{ name: 'test', passed: true, durationMs: 1 }] };
  item.reviews = [{ kind: 'full', model: 'reviewer-model', family: 'south', verdict: 'PASS', sha: item.headSha, summary: 'Holds.', findings: [], at: item.createdAt }];
  item.thread = { id: 'thread-123', turns: 2, family: 'north' };
  return item;
}

describe('the pull request description', () => {
  it('says what changed and shows the evidence', () => {
    const body = renderPullRequestBody(reviewed(), 'Saving a form survives a dropped connection.');
    expect(body).toContain('## What changes, and why\n\nRetry a failed save\n\nSaving a form survives a dropped connection.');
    expect(body).toContain('- PASS `test`');
    expect(body).toContain('- Independent review: PASS');
    expect(body).toContain('Request: https://example.invalid/issues/1');
  });

  it('leaves models, families, threads and history to the receipt', () => {
    const item = reviewed();
    const body = renderPullRequestBody(item);
    for (const noise of ['reviewer-model', 'north', 'south', 'thread-123', 'Written by', 'family', 'History', 'Agent calls']) {
      expect(body, noise).not.toContain(noise);
    }
    expect(renderReceipt(item)).toContain('Written by');
  });
});

describe('size bands', () => {
  it('asks for approval above 800 changed lines', () => {
    expect(scanClutter('', ['src/a.ts'], 900).notes).toEqual(['900 changed lines (over 800 needs approval to stay one change, unless it is all tests)']);
    expect(scanClutter('', ['src/a.ts'], 400).notes).toEqual([]);
  });
});
