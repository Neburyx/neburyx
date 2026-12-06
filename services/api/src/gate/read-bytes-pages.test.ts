import { expandPageSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { TEST_CURSOR_KEY } from '../testing/gate.js';
import { createCursorCodec } from './cursor/codec.js';
import { READ_ENVELOPE_BYTES } from './read-bytes.js';

const utf8 = (text: string): number => Buffer.byteLength(text, 'utf8');
const LARGEST = Number.MAX_SAFE_INTEGER;

describe('the cursor of a numbered page', () => {
  it('with its page number at the largest whole number still fits inside the bytes the read envelope allows for a cursor', () => {
    const codec = createCursorCodec({ key: TEST_CURSOR_KEY, clock: () => 1_000_000 });
    const binding = { source: 'x', principal: 'x', policyVersion: 'x', filterHash: 'f'.repeat(64), sort: 'observed-newest', target: 'expand-neighbors', targetVersion: 'x' };
    const cursor = codec.mint(binding, { phase: LARGEST, ts: '', tk: LARGEST, id: '', rtype: '', dir: 'out', nType: '', page: LARGEST });
    expect(utf8(cursor)).toBeLessThanOrEqual(READ_ENVELOPE_BYTES.cursor);
  });

  it('and the largest expansion page with its index at the largest whole number still fits inside the bytes the read envelope allows for a page', () => {
    const estimated = { value: LARGEST, quality: 'estimated', scope: 'x', observedAt: 'x' };
    const page = expandPageSchema.parse({ neighborType: 'x', returned: LARGEST, hasMore: true, matchingTotal: estimated, nextPageWithheld: true, window: { applied: 'partial', notAppliedTo: [], undatedLeftOut: LARGEST }, pageIndex: LARGEST });
    const bytes = utf8(JSON.stringify([page]).replaceAll('"x"', '""'));
    expect(bytes).toBeLessThanOrEqual(READ_ENVELOPE_BYTES.page);
  });
});
