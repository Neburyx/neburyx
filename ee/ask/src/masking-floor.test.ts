import type { ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createRunRecordReader } from './agent-run/record.js';
import { finishedRun, INVESTIGATION, PERSON, PLAN, RUN, SOURCE, storeWith } from './agent-run/checked-list-test-support.js';
import { resolveRecordScope } from './compose-agent.js';
import { withheldByPolicy } from './masking-floor.js';

const requestOf = (policyMasks?: () => Promise<boolean>): ExtensionRequest =>
  ({
    principalId: PERSON,
    investigation: { id: INVESTIGATION, sourceId: SOURCE },
    investigationReadable: async () => undefined,
    sourceReadable: async () => true,
    policyVersion: () => 'p1',
    mappingVersion: () => 'm1',
    packPatterns: () => ({ version: finishedRun().patternListVersion, patterns: [] }),
    ...(policyMasks === undefined ? {} : { policyMasks }),
  }) as unknown as ExtensionRequest;

describe('a stored record and the masking policy', () => {
  it('holds back a record made without the mask when the policy masks the person or the host cannot say, and never one made with it', async () => {
    expect(await withheldByPolicy(requestOf(async () => true), false)).toBe(true);
    expect(await withheldByPolicy(requestOf(), false)).toBe(true);
    expect(await withheldByPolicy(requestOf(async () => false), false)).toBe(false);
    expect(await withheldByPolicy(requestOf(async () => true), true)).toBe(false);
  });

  it.each([
    ['not masked', false, false, true],
    ['made without the mask and now masked', false, true, false],
    ['made with the mask and now masked', true, true, true],
  ])('reads the record of a run: %s', async (_case, mask, floored, given) => {
    const store = storeWith(finishedRun({ mask }));
    const read = createRunRecordReader({ store, resolveScope: resolveRecordScope, planVersion: PLAN });
    const answer = await read(requestOf(async () => floored), INVESTIGATION, RUN);
    expect(answer).toMatchObject(given ? { ok: true } : { ok: false, code: 'RECORD_NO_LONGER_VALID' });
  });
});
