import { askNarrowedSearchInputSchema, type AskNarrowedSearchInput, type AskNarrowedSearchRun, type SearchResult } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { SEARCH_EVIDENCE_ID } from '../gate/templates/search-evidence.js';
import { SEARCH_EXACT_ID } from '../gate/templates/search-exact.js';
import { SEARCH_RELATED_ID } from '../gate/templates/search-related.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { NEEDLE, PACK_A, PACK_B, T_OTHER, T_PROPERTY, T_REFERENCE, mappingOf, narrowingApp, narrowingRig, restrictedTo, type NarrowingNames } from '../testing/narrowing-rig.js';
import { postSearch, startSearchApp } from '../testing/search-app.js';

const inputOf = (names: NarrowingNames, narrow: AskNarrowedSearchInput['narrow'], entityTypes: string[] = [names.type, names.otherType]): AskNarrowedSearchInput => ({ params: { entityTypes, text: NEEDLE }, narrow });

const answered = (run: AskNarrowedSearchRun): { narrowed: NonNullable<Extract<AskNarrowedSearchRun, { status: 'ok' }>['result']>['narrowed']; result: SearchResult } => {
  if (run.status !== 'ok') throw new Error(`the search was refused: ${JSON.stringify(run.refusal)}`);
  return run.result;
};
const exactIds = (result: SearchResult): string[] => result.exact.map((node) => node.ref.stableId).sort();
const relatedIds = (result: SearchResult): string[] => result.related.hits.map((hit) => hit.node.ref.stableId).sort();

describe.each([['the first pack', PACK_A], ['a second pack with other names', PACK_B]])('a search narrowed to one property, on %s', (_pack, names) => {
  it('refuses a precomputed degree property to a person a type is hidden from as one the mapping does not have, before any read', async () => {
    const mapping = mappingOf(names, { degreeProperty: true });
    const free = narrowingRig(names, { mapping });
    expect((await free.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property }))).status).toBe('ok');
    const restricted = narrowingRig(names, { mapping, restricted: restrictedTo(names) });
    const run = await restricted.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property }));
    expect(run).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(restricted.executor.calls).toEqual([]);
  });

  it('matches that property only, for the exact group and for the related group', async () => {
    const rigged = narrowingRig(names);
    const exact = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property })));
    expect(exactIds(exact.result)).toEqual([T_PROPERTY]);
    const related = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'related', property: names.reference })));
    expect(relatedIds(related.result)).toEqual([T_REFERENCE]);
    // a canary: the other property of the type is a property the text matches, and a narrowing to it finds the other entity
    const other = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.other })));
    expect(exactIds(other.result)).toEqual([T_OTHER]);
  });

  it('goes through the same templates as the search that is not narrowed, with none new, and says what it was narrowed to', async () => {
    const wide = narrowingRig(names);
    await wide.searching.search({ traceId: 't', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: NEEDLE, entityTypes: [names.type, names.otherType] });
    const narrowed = narrowingRig(names);
    const run = answered(await narrowed.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property })));
    const allowed = new Set(wide.templatesRun());
    expect(narrowed.templatesRun().length).toBeGreaterThan(0);
    expect(narrowed.templatesRun().every((template) => allowed.has(template))).toBe(true);
    expect(run.narrowed).toEqual({ group: 'exact', property: names.property, entityTypes: [names.type] });
    const read = narrowed.executor.calls.find((call) => call.templateId === SEARCH_EXACT_ID);
    expect(read?.cypher).toContain(names.property);
    expect(read?.cypher).not.toContain(names.other);
    expect(wide.executor.calls.find((call) => call.templateId === SEARCH_EXACT_ID)?.cypher).toContain(names.other);
    const route = await wide.searching.search({ traceId: 't', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: NEEDLE });
    expect(route).not.toHaveProperty('narrowed');
    expect(Object.keys(run.result)).toEqual(Object.keys(route));
  });

  it.each([
    ['a property the mapping does not have', (n: NarrowingNames) => ({ group: 'exact' as const, property: 'nonesuch' + n.id })],
    ['a property that is on the other group\'s list', (n: NarrowingNames) => ({ group: 'exact' as const, property: n.reference })],
    ['a property of the other group named for the related group', (n: NarrowingNames) => ({ group: 'related' as const, property: n.property })],
  ])('refuses %s with ASK_INTENT_INVALID, before any read, naming nothing', async (_name, narrowOf) => {
    const rigged = narrowingRig(names);
    const narrow = narrowOf(names);
    const run = await rigged.runnerOf().searchNarrowed(inputOf(names, narrow));
    expect(run).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(JSON.stringify(run)).not.toContain(narrow.property);
    expect(rigged.executor.calls).toEqual([]);
  });

  it('refuses a property for the evidence group, and a property of a type that is not among the types searched, with nothing read', async () => {
    const rigged = narrowingRig(names);
    expect(await rigged.runnerOf().searchNarrowed({ params: { entityTypes: [names.type], text: NEEDLE }, narrow: { group: 'evidence', property: names.property } })).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property }, [names.otherType]))).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(rigged.executor.calls).toEqual([]);
  });

  it('is NOT_FOUND for a source that is not configured or not the caller\'s, whether the property is valid or not, before anything is read', async () => {
    const rigged = narrowingRig(names);
    for (const sourceId of ['nonesuch', 'locked']) {
      for (const property of [names.property, 'nonesuch']) {
        const run = await rigged.runnerOf(LOCAL_PRINCIPAL, { sourceId }).searchNarrowed(inputOf(names, { group: 'exact', property }));
        expect(run, `${sourceId} ${property}`).toEqual({ status: 'refused', refusal: { code: 'NOT_FOUND' } });
      }
    }
    expect(rigged.executor.calls).toEqual([]);
  });

  it('does not search a personal-data property of a masked request, and refuses a narrowing to it as it refuses a property that is not listed', async () => {
    const rigged = narrowingRig(names);
    const unmasked = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.other })));
    expect(exactIds(unmasked.result)).toEqual([T_OTHER]);
    rigged.executor.calls.length = 0;
    const masked = await rigged.runnerOf(LOCAL_PRINCIPAL, { mask: true }).searchNarrowed(inputOf(names, { group: 'exact', property: names.other }));
    const missing = await rigged.runnerOf(LOCAL_PRINCIPAL, { mask: true }).searchNarrowed(inputOf(names, { group: 'exact', property: 'nonesuch' }));
    expect(masked).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(masked).toEqual(missing);
    expect(rigged.executor.calls).toEqual([]);
  });

  it('refuses an input that is not strict: no group, another key, a field that could carry query text', async () => {
    const rigged = narrowingRig(names);
    const base = inputOf(names, { group: 'exact', property: names.property });
    const bad: unknown[] = [
      { params: base.params, narrow: { property: names.property } },
      { ...base, extra: 1 },
      { ...base, query: 'MATCH (n) RETURN n' },
      { ...base, narrow: { ...base.narrow, cypher: 'MATCH (n) RETURN n' } },
      { params: { ...base.params, query: 'x' }, narrow: base.narrow },
      { params: base.params, narrow: { group: 'startsWith' } },
    ];
    for (const input of bad) {
      expect(askNarrowedSearchInputSchema.safeParse(input).success).toBe(false);
      expect(await rigged.runnerOf().searchNarrowed(input as never)).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    }
    expect(rigged.executor.calls).toEqual([]);
  });

  it('is not settable from the search route, which refuses the fields', async () => {
    const { app } = await startSearchApp();
    for (const extra of [{ property: names.property }, { narrowed: true }]) expect((await postSearch(app, { sourceId: 'demo', text: NEEDLE, ...extra })).statusCode).toBe(400);
    await app.close();
  });

  it('does not refuse a listed property that has no online index: nothing is read for it and the answer says it was not searchable', async () => {
    const rigged = narrowingRig(names, { unindexed: [names.property] });
    const run = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property }, [names.type])));
    expect(run.result.searchable).toBe(false);
    expect(run.result.disabledTypes.map((entry) => [entry.entityType, entry.property, entry.typeSearched])).toEqual([[names.type, names.property, false]]);
    expect(run.narrowed.property).toBe(names.property);
    expect(rigged.dataStatements()).toEqual([]);
  });

  it('searches a shared property on the types that have an index for it, and names only the types that have none', async () => {
    const shared = { ...names, otherType: names.otherType };
    const mapping = mappingOf(shared, { sharedProperty: true });
    const rigged = narrowingRig(shared, { mapping, unindexed: [names.property] });
    const run = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property })));
    expect(run.result.searchable).toBe(true);
    expect(run.result.disabledTypes.map((entry) => [entry.entityType, entry.property, entry.typeSearched])).toEqual([[names.type, names.property, false]]);
    expect(run.narrowed.entityTypes).toEqual([names.type, names.otherType]);
    // the label is the types the narrowing applies to; the type with no index is named as not searched in disabledTypes
    expect(run.result.disabledTypes.filter((entry) => !entry.typeSearched).map((entry) => entry.entityType)).toEqual([names.type]);
    expect(rigged.dataStatements().map((call) => call.templateId)).toContain('entity-search');
  });
});

describe('the answer of a search that is not narrowed', () => {
  it('is what the search gave before: the unnarrowed search finds every property, as a canary for the narrowed ones', async () => {
    const rigged = narrowingRig(PACK_A);
    const result = await rigged.searching.search({ traceId: 't', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: NEEDLE, entityTypes: [PACK_A.type, PACK_A.otherType] });
    expect(exactIds(result)).toEqual([T_PROPERTY, T_OTHER, NEEDLE].sort());
  });
});

/** The most gate reads one narrowed call makes, written in the story's evidence: the schema read, the page of the group and the facet read (the context read needs two groups). */
const MOST_GATE_READS = 3;
const TEMPLATE = { exact: SEARCH_EXACT_ID, related: SEARCH_RELATED_ID, evidence: SEARCH_EVIDENCE_ID };

describe.each([['the first pack', PACK_A], ['a second pack with other names', PACK_B]])('a search narrowed to a group, on %s', (_pack, names) => {
  it.each(['exact', 'related'] as const)('reads the %s group and no other group, and the reads it makes are counted', async (group) => {
    const rigged = narrowingRig(names);
    const run = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group })));
    const templates = rigged.templatesRun().filter((id) => id !== 'schema-indexes');
    const others = (['exact', 'related', 'evidence'] as const).filter((other) => other !== group);
    for (const other of others) expect(templates, `a ${other} read`).not.toContain(TEMPLATE[other]);
    expect(templates).toContain(TEMPLATE[group]);
    expect(run.narrowed).toEqual({ group, entityTypes: group === 'exact' ? [names.type, names.otherType] : [names.type] });
    // the reads of one narrowed call: the schema read, the group's page and the facet read at most
    expect(rigged.templatesRun().length).toBeLessThanOrEqual(MOST_GATE_READS);
    for (const other of others) {
      const read = other === 'exact' ? run.result.searchable : other === 'related' ? run.result.related.searchable : run.result.evidence.searchable;
      expect(read, `${other} is not read`).toBe(false);
    }
  });

  it('reads the evidence group alone with no entity group read', async () => {
    const rigged = narrowingRig(names);
    const run = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'evidence' })));
    const templates = rigged.templatesRun();
    expect(templates).not.toContain(TEMPLATE.exact);
    expect(templates).not.toContain(TEMPLATE.related);
    expect(run.narrowed).toEqual({ group: 'evidence', entityTypes: [] });
    expect(templates.length).toBeLessThanOrEqual(MOST_GATE_READS);
  });

  it('says nothing was searchable, and reads nothing, when a masked request is narrowed to a group whose only properties are personal data', async () => {
    const only = { ...names, other: names.other };
    const mapping = mappingOf(only, { onlyPersonal: true });
    const rigged = narrowingRig(only, { mapping });
    const run = answered(await rigged.runnerOf(LOCAL_PRINCIPAL, { mask: true }).searchNarrowed(inputOf(only, { group: 'exact' }, [only.type])));
    expect(run.result.searchable).toBe(false);
    expect(rigged.dataStatements()).toEqual([]);
  });

  it('counts the facets of the narrowed targets only, while a search the route makes for the same group keeps every facet', async () => {
    const full = narrowingRig(names);
    const narrowedFull = answered(await full.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property })));
    const alone = narrowingRig(names, { omit: [T_OTHER, T_REFERENCE, NEEDLE] });
    const narrowedAlone = answered(await alone.runnerOf().searchNarrowed(inputOf(names, { group: 'exact', property: names.property })));
    expect(narrowedFull.result.facets).toEqual(narrowedAlone.result.facets);
    expect(narrowedFull.result.facets).toBeDefined();
    const route = await full.searching.search({ traceId: 't', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: NEEDLE, entityTypes: [names.type, names.otherType], matchModes: ['exact'] });
    const holds = (facets: SearchResult['facets'], mode: 'exact' | 'related'): number => {
      const count = facets?.searchable === true ? facets.matchMode.find((entry) => entry.mode === mode)?.count : undefined;
      return count !== undefined && 'value' in count ? count.value : 0;
    };
    expect(holds(route.facets, 'related')).toBeGreaterThan(0);
    expect(holds(narrowedFull.result.facets, 'related')).toBe(0);
  });

  it.each(['exact', 'related', 'evidence'] as const)('gives the groups it did not read the counts and labels the service gives for a group that was not read, when narrowed to %s', async (group) => {
    const rigged = narrowingRig(names);
    const run = answered(await rigged.runnerOf().searchNarrowed(inputOf(names, { group })));
    const direct = await narrowingRig(names).searching.search({ traceId: 't', principal: LOCAL_PRINCIPAL, sourceId: 'demo', mask: false, text: NEEDLE, entityTypes: [names.type, names.otherType], matchModes: [group] });
    expect(run.result.counts).toEqual(direct.counts);
    expect(run.result.related.count).toEqual(direct.related.count);
    expect(run.result.evidence.count).toEqual(direct.evidence.count);
    const unread = (['exact', 'related', 'evidence'] as const).filter((other) => other !== group);
    for (const other of unread) {
      const count = other === 'exact' ? run.result.counts.exact : other === 'related' ? run.result.related.count : run.result.evidence.count;
      expect(count, `${other} count`).toMatchObject({ value: 0, quality: 'exact' });
      expect(count.scope, `${other} scope`).toContain(other);
    }
  });

  it('keeps every facet for a search the route itself receives with matchModes, posted as the web client posts it', async () => {
    const { app } = await narrowingApp(names);
    const response = await postSearch(app, { sourceId: 'demo', text: NEEDLE, entityTypes: [names.type, names.otherType], matchModes: ['exact'] });
    expect(response.statusCode).toBe(200);
    const body = response.json<SearchResult>();
    const related = body.facets?.searchable === true ? body.facets.matchMode.find((entry) => entry.mode === 'related')?.count : undefined;
    expect(related !== undefined && 'value' in related ? related.value : 0).toBeGreaterThan(0);
    expect(body.related.searchable).toBe(false);
    await app.close();
  });

  it('refuses a group that is not one of the three, with nothing read', async () => {
    const rigged = narrowingRig(names);
    expect(await rigged.runnerOf().searchNarrowed(inputOf(names, { group: 'startsWith' as never }))).toEqual({ status: 'refused', refusal: { code: 'ASK_INTENT_INVALID' } });
    expect(rigged.executor.calls).toEqual([]);
  });
});
