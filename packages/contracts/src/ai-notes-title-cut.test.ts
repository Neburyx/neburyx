import { describe, expect, it } from 'vitest';
import { aiNotesResponseSchema } from './ai-notes.js';

const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
const response = (citation: object) => ({
  entries: [{ tokenId: 't1', label: 'AI-drafted', model: 'm', generatedAt: '2026-12-05T10:00:00.000Z', sentences: [{ text: 'A sentence.', citations: [citation] }], coverage: 'c' }],
  skipped: [],
});
const citation = (over: object = {}) => ({ kind: 'entity', ref, title: 'Ana Si', type: 'widget', ...over });

describe('the citation of a rebuilt AI notes response', () => {
  it('takes a citation without titleCut as before and one with it', () => {
    expect(aiNotesResponseSchema.safeParse(response(citation())).success).toBe(true);
    expect(aiNotesResponseSchema.safeParse(response(citation({ title: 'Ana Si…', titleCut: { limitBytes: 6 } }))).success).toBe(true);
  });

  it.each([{}, { limitBytes: 0 }, { limitBytes: -1 }, { limitBytes: 2.5 }, { limitBytes: 6, extra: 1 }])('refuses a titleCut of %j', (bad) => {
    expect(aiNotesResponseSchema.safeParse(response(citation({ titleCut: bad }))).success).toBe(false);
  });
});
