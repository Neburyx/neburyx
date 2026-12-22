import { describe, expect, it } from 'vitest';
import { storedAiNotesEntrySchema } from './ai-notes.js';

const version = storedAiNotesEntrySchema.shape.policyVersion;

describe('the policy version of a stored AI notes entry', () => {
  it('is the version of a decision on a source, or absent', () => {
    for (const kept of ['investigator.g0.s0.m1', 'administrator.g12.s1.m0', undefined]) expect(version.safeParse(kept).success, String(kept)).toBe(true);
    for (const bad of ['', 'none', 'p1', 'investigator.g2', 'investigator.g02.s0.m1']) expect(version.safeParse(bad).success, bad).toBe(false);
  });
});
