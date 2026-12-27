import type { ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createListRoutes } from './list-route.js';

describe('the packs of an investigation whose source the policy cannot decide on', () => {
  it('is a fault, and never an investigation that is not there; no record is read', async () => {
    const reads: unknown[] = [];
    const store = { list: (asked: unknown) => (reads.push(asked), Promise.resolve({ packs: [] })), findings: () => Promise.resolve(new Set<string>()) };
    const route = createListRoutes({ current: () => ({ ready: true, store: store as never }), retentionDays: () => undefined }).find((each) => each.url.includes(':id'));
    const fault = Object.assign(new Error('the policy could not answer'), { code: 'INTERNAL_ERROR' });
    const request = {
      principalId: '01939999-0000-7000-8000-0000000000aa',
      principalRole: 'investigator',
      query: {},
      url: '/v1/investigations/inv-1/evidence-packs',
      investigation: { id: 'inv-1', sourceId: 'alpha' },
      investigationLabels: () => Promise.resolve([{ id: 'inv-1', sourceId: 'alpha', title: 'A title' }]),
      cursors: {},
      policyVersion: () => Promise.reject(fault),
    } as unknown as ExtensionRequest;

    await expect(route?.handler(request)).rejects.toBe(fault);
    expect(reads).toEqual([]);
  });
});
