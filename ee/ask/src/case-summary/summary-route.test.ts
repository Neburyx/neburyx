import type { CaseSummaryInput, ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createSummaryRoute } from './summary-route.js';

const INVESTIGATION = '0192f000-0000-7000-8000-000000000001';

/** A click whose decision on the source cannot be made, with what the route reads and records counted. */
function unversioned(sourceReadable: boolean) {
  const reads: unknown[] = [];
  const outcomes: string[] = [];
  const request = {
    principalId: '01939999-0000-7000-8000-0000000000aa',
    principalRole: 'investigator',
    traceId: 'tr-1',
    signal: new AbortController().signal,
    body: { investigationId: INVESTIGATION, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], edges: [], aggregates: [], derived: [] },
    policyVersion: () => Promise.reject(new Error('no decision')),
    sourceReadable: () => Promise.resolve(sourceReadable),
    caseSummarizer: {
      maxElements: 10,
      availability: () => ({ available: true }),
      recordEarlyEnd: ({ outcome }: { outcome: string }) => Promise.resolve(void outcomes.push(outcome)),
      summarize: () => Promise.reject(new Error('never')),
    },
    readElements: () => {
      reads.push(1);
      return Promise.reject(Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' }));
    },
  } as unknown as ExtensionRequest;
  return { run: () => createSummaryRoute().handler(request), reads, outcomes };
}

describe('a case summary with no decision on the source', () => {
  it('is refused before anything is read, with one closing record', async () => {
    const held = unversioned(true);

    await expect(held.run()).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(held.reads).toEqual([]);
    expect(held.outcomes).toEqual(['read-failed']);
  });

  it('leaves a source the person may not read to the read, which refuses it as it does', async () => {
    const held = unversioned(false);

    await expect(held.run()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(held.outcomes).toEqual(['read-failed']);
  });
});

describe('the case summary of a person with a hidden type', () => {
  it('gives the summarizer the names of the hidden types beside what the gate returned, and no name when nothing is hidden', async () => {
    const seen: CaseSummaryInput[] = [];
    const reading = { nodes: [], edges: [], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'coverage' }, uncounted: 0 };
    for (const hidden of [{ entityTypes: ['gizmo'], relationshipTypes: [], names: ['gizmo'] }, undefined]) {
      const request = {
        principalId: '01939999-0000-7000-8000-0000000000aa',
        principalRole: 'investigator',
        traceId: 'tr-1',
        signal: new AbortController().signal,
        body: { investigationId: INVESTIGATION, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], edges: [], aggregates: [], derived: [] },
        policyVersion: () => Promise.resolve('p1'),
        hiddenTypes: () => hidden,
        typeDescriptions: (sourceId: string) => ({ entityTypes: [{ type: 'widget', label: sourceId, displayName: 'Shown widget' }], relationshipTypes: [] }),
        readElements: () => Promise.resolve(reading),
        caseSummarizer: { maxElements: 10, availability: () => ({ available: true }), summarize: (input: CaseSummaryInput) => (seen.push(input), Promise.resolve({ status: 'timeLimit', calls: 0 })) },
      } as unknown as ExtensionRequest;
      await createSummaryRoute().handler(request);
    }
    expect(seen.map((input) => input.hiddenNames)).toEqual([['gizmo'], undefined]);
    expect(seen.map((input) => input.typeDescriptions?.entityTypes)).toEqual(Array(2).fill([{ type: 'widget', label: 'demo', displayName: 'Shown widget' }]));
    expect(seen.map((input) => input.reading)).toEqual([reading, reading]);
  });
});
