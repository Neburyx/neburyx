import { describe, expect, it } from 'vitest';
import { createAskRunnerFactory } from './ask-runner.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { NEEDLE, PACK_A, PACK_B, mappingOf, narrowingRig, restrictedTo, type NarrowingNames } from '../testing/narrowing-rig.js';

describe.each([['the first pack', PACK_A], ['a second pack with other names', PACK_B]])('the searchable properties of a source, on %s', (_pack, names) => {
  const listed = (names: NarrowingNames, personal: boolean) => [
    { entityType: names.type, exact: personal ? [names.property] : [names.property, names.other], related: [names.reference] },
    { entityType: names.otherType, exact: [names.otherId], related: [] },
  ];

  it('gives the mapping\'s lists by entity type and group, in its order, and reads nothing from the source', async () => {
    const rigged = narrowingRig(names);
    expect(await rigged.runnerOf().searchableProperties()).toEqual({ status: 'ok', types: listed(names, false) });
    expect(rigged.executor.calls).toEqual([]);
  });

  it('leaves the personal-data properties out of a masked request\'s lists, and a type left with none out of the answer', async () => {
    const rigged = narrowingRig(names);
    expect(await rigged.runnerOf(LOCAL_PRINCIPAL, { mask: true }).searchableProperties()).toEqual({ status: 'ok', types: listed(names, true) });
    const only = narrowingRig(names, { mapping: mappingOf(names, { onlyPersonal: true }) });
    expect(await only.runnerOf(LOCAL_PRINCIPAL, { mask: true }).searchableProperties()).toEqual({ status: 'ok', types: [{ entityType: names.otherType, exact: [names.otherId], related: [] }] });
    expect(await only.runnerOf().searchableProperties()).toMatchObject({ status: 'ok', types: [{ entityType: names.type, exact: [names.other], related: [] }, { entityType: names.otherType }] });
  });

  it('is the same NOT_FOUND for a source that is not configured and one that is not the caller\'s, before anything is read', async () => {
    const rigged = narrowingRig(names);
    const missing = await rigged.runnerOf(LOCAL_PRINCIPAL, { sourceId: 'nonesuch' }).searchableProperties();
    const locked = await rigged.runnerOf(LOCAL_PRINCIPAL, { sourceId: 'locked' }).searchableProperties();
    expect(missing).toEqual({ status: 'refused', refusal: { code: 'NOT_FOUND' } });
    expect(locked).toEqual(missing);
    expect(rigged.executor.calls).toEqual([]);
  });

  it.each([false, true])('agrees with the narrowed search: every listed property is accepted and a property that is not listed is refused (masked: %s)', async (mask) => {
    const rigged = narrowingRig(names);
    const run = await rigged.runnerOf(LOCAL_PRINCIPAL, { mask }).searchableProperties();
    if (run.status !== 'ok') throw new Error('the lists were refused');
    for (const type of run.types) {
      for (const group of ['exact', 'related'] as const) {
        for (const property of type[group]) {
          const answer = await rigged.runnerOf(LOCAL_PRINCIPAL, { mask }).searchNarrowed({ params: { entityTypes: [type.entityType], text: NEEDLE }, narrow: { group, property } });
          expect(answer.status, `${type.entityType} ${group} ${property}`).toBe('ok');
        }
      }
    }
    for (const property of mask ? [names.other, 'nonesuch'] : ['nonesuch']) {
      expect(await rigged.runnerOf(LOCAL_PRINCIPAL, { mask }).searchNarrowed({ params: { entityTypes: [names.type], text: NEEDLE }, narrow: { group: 'exact', property } })).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    }
  });
});

describe('the searchable properties for a person with a hidden type', () => {
  it('are those of the types they may see, and no hidden type is named', async () => {
    const mapping = mappingOf(PACK_A);
    const rigged = narrowingRig(PACK_A, { hidden: { entityTypes: [PACK_A.otherType] } });
    const run = await rigged.runnerOf().searchableProperties();
    expect(run.status === 'ok' && run.types.map((each) => each.entityType)).toEqual([PACK_A.type]);
    expect(run).toMatchObject({ status: 'ok', types: [{ entityType: PACK_A.type }] });
    expect(JSON.stringify(run)).not.toContain(PACK_A.otherType);
    expect(mapping.sources[0]?.entities.map((entity) => entity.type)).toContain(PACK_A.otherType);
  });
});

describe('a property a person may not search by', () => {
  it('is not listed for a masked request where it is personal data', async () => {
    const run = await narrowingRig(PACK_A).runnerOf(LOCAL_PRINCIPAL, { mask: true }).searchableProperties();
    expect(run.status === 'ok' ? run.types.flatMap((type) => type.exact) : run.status).not.toContain(PACK_A.other);
  });

  it('is refused, with no read, where it counts what a type hidden from the person adds to', async () => {
    const mapping = mappingOf(PACK_A, { degreeProperty: true });
    const restricted = narrowingRig(PACK_A, { mapping, restricted: restrictedTo(PACK_A) });
    const run = await restricted.runnerOf().searchNarrowed({ params: { entityTypes: [PACK_A.type, PACK_A.otherType], text: NEEDLE }, narrow: { group: 'exact', property: PACK_A.property } });
    expect(run.status).toBe('refused');
    expect(restricted.executor.calls).toEqual([]);
  });
});

describe('a runner built without the access check', () => {
  it('offers no list of the searchable properties', () => {
    const rigged = narrowingRig(PACK_A);
    const unused = { run: () => Promise.reject(new Error('not used')) } as never;
    const factory = createAskRunnerFactory({ templateRuns: unused, entities: unused, degrees: unused, expansions: unused, derivedNeighbors: unused, edges: unused, searching: rigged.searching, paths: unused, savedRuns: unused, fileQueries: unused, mapping: mappingOf(PACK_A), views: unused });
    expect(factory({ principal: LOCAL_PRINCIPAL, traceId: 't' })({ sourceId: 'demo', mask: false }).searchableProperties).toBeUndefined();
  });
});
