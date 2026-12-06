import { nodeSchema, unreferencedHitSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { READ_ENVELOPE_BYTES } from './read-bytes.js';
import { VALUE_BYTES_CEILING } from '../mapping/budgets.js';

const utf8 = (text: string): number => Buffer.byteLength(text, 'utf8');
const STAND_IN = 'x';
const emptied = (shape: unknown): number => utf8(JSON.stringify(shape).replaceAll(`"${STAND_IN}"`, '""'));
const ref = { sourceId: STAND_IN, entityType: STAND_IN, stableId: STAND_IN };

describe('the masked flag in the read envelope', () => {
  it('leaves the largest node element, with the flag, inside the bytes the envelope allows an element', () => {
    const shape = nodeSchema.parse({ ref, display: { title: STAND_IN, type: STAND_IN, styleRules: [], truncated: { limit: VALUE_BYTES_CEILING }, masked: true }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: false, canExport: false } });
    expect(emptied(shape) + 1).toBeLessThanOrEqual(READ_ENVELOPE_BYTES.element);
  });

  it('leaves the largest unreferenced hit, with the flag, inside the same bytes', () => {
    const shape = unreferencedHitSchema.parse({ entityType: STAND_IN, title: STAND_IN, properties: [], reason: 'stable-id-over-bound', titleTruncated: { limit: VALUE_BYTES_CEILING }, masked: false });
    expect(emptied(shape) + 1).toBeLessThanOrEqual(READ_ENVELOPE_BYTES.element);
  });
});
