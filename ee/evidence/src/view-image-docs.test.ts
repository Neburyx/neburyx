import { readFileSync } from 'node:fs';
import { MAX_VIEW_IMAGE_AREA, MAX_VIEW_IMAGE_BYTES, MAX_VIEW_IMAGE_EDGE } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { EVIDENCE_PACK_CAPTURE_BODY_LIMIT } from './capture-route.js';

const docs = readFileSync(new URL('../../../docs/evidence-packs.md', import.meta.url), 'utf8');
const grouped = (value: number): string => value.toLocaleString('en-US');

describe('the documentation of the picture of the view', () => {
  it('states the numbers and names the code holds', () => {
    expect(docs).toContain(`${grouped(MAX_VIEW_IMAGE_BYTES)} bytes`);
    expect(docs).toContain(`${grouped(MAX_VIEW_IMAGE_EDGE)} pixels each`);
    expect(docs).toContain(`${grouped(MAX_VIEW_IMAGE_AREA)} pixels in all`);
    expect(docs).toContain(`${grouped(4 * Math.ceil(MAX_VIEW_IMAGE_BYTES / 3))} characters`);
    expect(docs).toContain(`\`${EVIDENCE_PACK_CAPTURE_BODY_LIMIT}\` bytes`);
    expect(docs).toContain('"reason": "not-drawn"');
    expect(docs).toContain('`view-image-refused`');
    expect(docs).toContain('`manifest-absent-but-present`');
  });
});
