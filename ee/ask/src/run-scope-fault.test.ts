import { describe, expect, it } from 'vitest';
import type { StartRequest } from './agent-run/lifecycle.js';
import { resolveRecordScope } from './compose-agent.js';

const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';

/** What the application throws for a check that refuses: an error that carries its code. */
const refusal = (code: string) => Object.assign(new Error(code), { code });

const requestOf = (over: Partial<StartRequest> = {}): StartRequest =>
  ({
    investigation: { id: INVESTIGATION, sourceId: 'demo' },
    body: {},
    policyVersion: async () => 'p1',
    mappingVersion: () => 'm1',
    investigationReadable: async () => undefined,
    sourceReadable: async () => true,
    policyMasks: async () => false,
    ...over,
  }) as unknown as StartRequest;

const resolve = (over: Partial<StartRequest>) => resolveRecordScope(requestOf(over), INVESTIGATION, false);
const rejecting = (error: unknown) => () => Promise.reject(error);

describe('the scope of a run that cannot be had', () => {
  it('tells a fault from a decision about the person', async () => {
    const decided: Partial<StartRequest>[] = [
      { investigationReadable: rejecting(refusal('NOT_FOUND')) },
      { investigationReadable: rejecting(refusal('CONFLICT')) },
      { investigationReadable: rejecting(refusal('ACCESS_DENIED')) },
      { sourceReadable: async () => false },
    ];
    for (const over of decided) expect(await resolve(over)).toEqual({ status: 'not-available' });
    const faulted: Partial<StartRequest>[] = [
      { investigationReadable: rejecting(new Error('connection lost')) },
      { investigationReadable: rejecting(refusal('INTERNAL_ERROR')) },
      { sourceReadable: rejecting(new Error('the policy threw')) },
      { policyVersion: rejecting(new Error('the policy threw')) },
    ];
    for (const over of faulted) expect(await resolve(over)).toEqual({ status: 'not-available', fault: true });
  });
});
