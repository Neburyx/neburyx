import type { CaseSummaryInput, ExtensionRequest, ReadingDecision } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createElementsReader } from '../../../../services/api/src/graph/elements-reader.js';
import { createSourceAccess } from '../../../../services/api/src/investigations/source-access.js';
import { parseMapping } from '../../../../services/api/src/mapping/load.js';
import { routeCatalogsFor } from '../../../../services/api/src/registry/route-catalogs.js';
import { communitySeams } from '../../../../services/api/src/seams/community-seams.js';
import { changingPolicy } from '../../../../services/api/src/testing/hidden-types-fixtures.js';
import { baseSource, fileOf } from '../../../../services/api/src/testing/mapping.js';
import { principalFixture } from '../../../../services/api/src/testing/principal-fixture.js';
import { createSummaryRoute } from './summary-route.js';

const INVESTIGATION = '0192f000-0000-7000-8000-000000000001';

/** A click whose decision on the source cannot be made, with what the route reads and records counted. */
function unversioned(sourceReadable: boolean | Error, decision = new Error('no decision')) {
  const reads: unknown[] = [];
  const outcomes: string[] = [];
  const request = {
    principalId: '01939999-0000-7000-8000-0000000000aa',
    principalRole: 'investigator',
    traceId: 'tr-1',
    signal: new AbortController().signal,
    body: { investigationId: INVESTIGATION, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], edges: [], aggregates: [], derived: [] },
    policyVersion: () => Promise.reject(decision),
    sourceReadable: () => (sourceReadable instanceof Error ? Promise.reject(sourceReadable) : Promise.resolve(sourceReadable)),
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

  it.each([true, false])('is a fault, and no refusal of the person, where the policy could not answer: source readable %s', async (sourceReadable) => {
    const fault = Object.assign(new Error('the policy could not answer'), { code: 'INTERNAL_ERROR' });
    const held = unversioned(sourceReadable, fault);

    await expect(held.run()).rejects.toBe(fault);
    expect(held.reads).toEqual([]);
    expect(held.outcomes).toEqual(['read-failed']);
  });

  it('lets through what the check of the source refuses with, so that it is not told as a lost grant', async () => {
    const refusal = Object.assign(new Error('SOURCE_UNAVAILABLE'), { code: 'SOURCE_UNAVAILABLE' });
    const held = unversioned(refusal);

    await expect(held.run()).rejects.toBe(refusal);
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
    const catalog = { entityTypes: [{ type: 'widget', label: 'demo', displayName: 'Shown widget' }], relationshipTypes: [] };
    const readings: unknown[] = [];
    for (const hidden of [{ entityTypes: ['gizmo'], relationshipTypes: [], names: ['gizmo'], shown: { entityTypes: ['widget'], relationshipTypes: [], derivedRules: [] } }, undefined]) {
      const read = { ...reading, readUnder: { policyVersion: 'p1', hiddenTypes: hidden, typeDescriptions: catalog } };
      readings.push(read);
      const request = {
        principalId: '01939999-0000-7000-8000-0000000000aa',
        principalRole: 'investigator',
        traceId: 'tr-1',
        signal: new AbortController().signal,
        body: { investigationId: INVESTIGATION, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], edges: [], aggregates: [], derived: [] },
        policyVersion: () => Promise.resolve('p1'),
        hiddenTypes: () => hidden,
        typeDescriptions: () => catalog,
        readElements: () => Promise.resolve(read),
        caseSummarizer: { maxElements: 10, availability: () => ({ available: true }), summarize: (input: CaseSummaryInput) => (seen.push(input), Promise.resolve({ status: 'timeLimit', calls: 0 })) },
      } as unknown as ExtensionRequest;
      await createSummaryRoute().handler(request);
    }
    expect(seen.map((input) => input.hiddenNames)).toEqual([['gizmo'], undefined]);
    expect(seen.map((input) => input.reading)).toEqual(readings);
  });
});

const EMPTY_READING = { nodes: [] as never[], edges: [] as never[], unresolved: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'coverage' }, uncounted: 0 } as const;
const BODY = { investigationId: INVESTIGATION, sourceId: 'demo', entities: [{ sourceId: 'demo', entityType: 'node_a', stableId: 'a-1' }], edges: [], aggregates: [], derived: [] };

/** A click whose decision and catalogs as the request began are `began`, over the elements read `read` gives; what was recorded and what reached the summarizer are counted. */
function click(began: Partial<ExtensionRequest>, read: NonNullable<ExtensionRequest['readElements']>) {
  const outcomes: string[] = [];
  const summarized: CaseSummaryInput[] = [];
  const request = {
    principalId: '01939999-0000-7000-8000-0000000000aa',
    principalRole: 'investigator',
    traceId: 'tr-1',
    signal: new AbortController().signal,
    body: BODY,
    policyVersion: () => Promise.resolve('investigator.g1.s0.m0'),
    sourceReadable: () => Promise.resolve(true),
    caseSummarizer: {
      maxElements: 10,
      availability: () => ({ available: true }),
      recordEarlyEnd: ({ outcome }: { outcome: string }) => Promise.resolve(void outcomes.push(outcome)),
      summarize: (input: CaseSummaryInput) => (summarized.push(input), Promise.resolve({ status: 'timeLimit', calls: 0 })),
    },
    readElements: read,
    ...began,
  } as unknown as ExtensionRequest;
  return { run: () => createSummaryRoute().handler(request), outcomes, summarized };
}

describe('a case summary whose elements were read under other access than the request began with', () => {
  const under = { policyVersion: 'investigator.g1.s0.m0', hiddenTypes: undefined, typeDescriptions: undefined };

  it.each([
    ['another version', { ...under, policyVersion: 'investigator.g2.s0.m0' }],
    ['the masking begun', { ...under, policyVersion: 'investigator.g1.s0.m1' }],
    ['a type hidden', { ...under, hiddenTypes: { entityTypes: ['gizmo'], relationshipTypes: [], names: ['gizmo'], shown: { entityTypes: ['node_a'], relationshipTypes: [], derivedRules: [] } } }],
    ['another catalog', { ...under, typeDescriptions: { entityTypes: [], relationshipTypes: [] } }],
    ['no decision reported', undefined],
  ])('is refused as a conflict with %s, with one closing record and nothing sent', async (_, readUnder) => {
    const held = click({}, () => Promise.resolve({ ...EMPTY_READING, ...(readUnder === undefined ? {} : { readUnder: readUnder as ReadingDecision }) }));

    await expect(held.run()).rejects.toMatchObject({ code: 'CONFLICT', reason: 'read-access-changed' });
    expect(held.outcomes).toEqual(['read-failed']);
    expect(held.summarized).toEqual([]);
  });

  it.each([
    ['a decision that changed during the batched read', Object.assign(new Error('CONFLICT'), { code: 'CONFLICT' })],
    ['a grant that ended, or a second decision that cannot be made', Object.assign(new Error('NOT_FOUND'), { code: 'NOT_FOUND' })],
  ])('ends as the read ends for %s, with nothing sent', async (_, failure) => {
    const held = click({}, () => Promise.reject(failure));

    await expect(held.run()).rejects.toBe(failure);
    expect(held.outcomes).toEqual(['read-failed']);
    expect(held.summarized).toEqual([]);
  });

  describe('through the reader of the product', () => {
    const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
    const declaredTypesOf = () => ({ entityTypes: new Set(mapping.sources[0]?.entities.map((entity) => entity.type)), relationshipTypes: new Set(mapping.sources[0]?.relationships.map((relationship) => relationship.type)) });

    async function changedAfterTheCatalogs(after: Parameters<typeof changingPolicy>[0]) {
      const { policy, arm } = changingPolicy(after, 0);
      const catalogs = await routeCatalogsFor(policy, mapping, principalFixture, declaredTypesOf);
      arm();
      const access = createSourceAccess({ durableAudit: communitySeams().audit, mapping, seams: { policy, audit: communitySeams().audit }, declaredTypesOf, logger: { warn: () => undefined } });
      const shownReader = { read: () => Promise.resolve({ nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'coverage' }, uncounted: 0 }) };
      const investigations = { stored: () => Promise.resolve({ investigation: { id: INVESTIGATION, sourceId: 'demo', sourceState: 'available' } } as never) };
      const read = createElementsReader({ mapping, shownReader, investigations, access, principal: principalFixture, traceId: 'tr-1', signal: new AbortController().signal });
      return click({ policyVersion: () => Promise.resolve('none'), hiddenTypes: catalogs.hiddenTypes, typeDescriptions: catalogs.typeDescriptions }, read);
    }

    it('is refused when a type is hidden after the catalogs were taken and before the read: no name of it reaches the summarizer', async () => {
      const held = await changedAfterTheCatalogs({ entityTypes: ['node_b'] });

      await expect(held.run()).rejects.toMatchObject({ code: 'CONFLICT', reason: 'read-access-changed' });
      expect(held.summarized).toEqual([]);
    });

    it('drafts where nothing changed', async () => {
      const held = await changedAfterTheCatalogs({});

      await held.run();
      expect(held.summarized).toHaveLength(1);
    });
  });
});

describe('the references of a case summary from a person a type is hidden from', () => {
  it('reads and counts only those the person\'s view holds, and every one of them when nothing is hidden', async () => {
    const shown = { sourceId: 'demo', entityType: 'node_a', stableId: 'a-1' };
    const other = { sourceId: 'demo', entityType: 'gizmo', stableId: 'g-1' };
    const hidden = { entityTypes: ['gizmo'], relationshipTypes: [], names: ['gizmo'], shown: { entityTypes: ['node_a'], relationshipTypes: [], derivedRules: [] } };
    for (const [held, expected] of [[hidden, [shown]], [undefined, [shown, other]]] as const) {
      const asked: unknown[] = [];
      const read = { ...EMPTY_READING, readUnder: { policyVersion: 'investigator.g1.s0.m0', hiddenTypes: held, typeDescriptions: undefined } } as unknown as Awaited<ReturnType<NonNullable<ExtensionRequest['readElements']>>>;
      const clicked = click({ body: { ...BODY, entities: [shown, other] }, hiddenTypes: () => held }, (_scope, refs) => (asked.push(refs.entities), Promise.resolve(read)));
      await clicked.run();
      expect(asked).toEqual([expected]);
    }
  });
});

describe('a case summary of a source found no longer readable once the model has answered', () => {
  const readUnder = { policyVersion: 'investigator.g1.s0.m0', hiddenTypes: undefined, typeDescriptions: undefined } as ReadingDecision;

  it.each([false, true])('refuses with one denied event under the action of the route, also when that write fails (%s)', async (down) => {
    const events: unknown[] = [];
    const held = click(
      {
        sourceReadable: () => Promise.resolve(false),
        audit: { record: (event) => (events.push(event), down ? Promise.reject(new Error('the writer is down')) : Promise.resolve()) },
        caseSummarizer: {
          maxElements: 10,
          availability: () => ({ available: true }),
          summarize: async (input: CaseSummaryInput) => {
            await input.confirm?.();
            return { status: 'timeLimit', calls: 0 };
          },
        } as unknown as ExtensionRequest['caseSummarizer'],
      },
      () => Promise.resolve({ ...EMPTY_READING, readUnder }),
    );

    await expect(held.run()).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(events.filter((event) => (event as { action: string }).action === 'ai.case-summary.read')).toEqual([{ actorId: '01939999-0000-7000-8000-0000000000aa', actorRole: 'investigator', action: 'ai.case-summary.read', result: 'denied', sourceId: 'demo', investigationId: INVESTIGATION, traceId: 'tr-1' }]);
  });
});
