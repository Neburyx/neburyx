import { createHostDispatch, type HostCeilings, type CeilingLimits } from '@neburyx/ee-assistant-agent';
import { parseAuditDetail, type AuditEvent, type ElementRefs, type ExtensionRequest, type GraphNode, type ScreeningRoles, type SummaryReading, type WatchlistInfo, type WatchlistMatch, type WatchlistsCapability } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { checkToolPolicy, policyToolOf } from './tool-policy.js';
import { SCREEN_LIST_SENTENCE, SCREEN_LIST_TOOL, screenListTool, type ScreeningRun } from './screen-list.js';

const SOURCE = 'src-1';
const INVESTIGATION = 'inv-1';
const key = (type: string, id: string): string => JSON.stringify(['node', SOURCE, type, id]);
const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const call = (args: Record<string, unknown>) => ({ callId: 'model-call-1', name: SCREEN_LIST_TOOL, args });

const LISTED_NAME = 'Quillon Marrow';
const LISTED_ID = 'ZZ-7781234';
const ENTRY_VALUES = [LISTED_NAME, LISTED_ID, 'Brevik Tallow'];

const info = (listId: string, kinds: readonly string[]): WatchlistInfo => ({ listId, version: 'v3', provenance: { source: 'An invented list' }, sha256: 'c'.repeat(64), entryCount: { quality: 'exact', value: 2, scope: 'entries in the list' }, loadedAt: '2026-12-01T00:00:00.000Z', identifierKinds: kinds });

/** A stand-in for the application's capability: exact, case-insensitive matches on the invented entries; a term with no letter or digit is refused as the library refuses it. */
function capability(over: { readonly lists?: readonly WatchlistInfo[] } = {}): WatchlistsCapability & { readonly seen: string[] } {
  const seen: string[] = [];
  const lists = over.lists ?? [info('list-one', ['serialtag'])];
  return {
    seen,
    lists: () => lists,
    screen: (request) => {
      const terms = [...(request.names ?? []), ...(request.identifiers ?? []).map((identifier) => identifier.value)];
      if (terms.some((term) => !/[a-z0-9]/i.test(term))) return { ok: false, code: 'empty-term' };
      seen.push(...terms);
      const matches: WatchlistMatch[] = terms.flatMap((term, index) =>
        ENTRY_VALUES.some((value) => value.toLowerCase() === term.toLowerCase())
          ? [{ listId: 'list-one', version: 'v3', provenance: { source: 'An invented list' }, entryId: 'e1', term: request.names === undefined ? { kind: 'identifier' as const, index, identifierKind: 'serialtag' } : { kind: 'name' as const, index }, matcher: { id: 'exact', version: '1.0.0' }, score: 1, reasons: [{ code: 'exact' }], explanation: 'same value after normalization' }]
          : [],
      );
      return { ok: true, value: { matches, matched: { quality: 'exact', value: matches.length, scope: 'input' }, scanned: terms.length, complete: true } };
    },
  };
}

const prop = (keyName: string, value: string | undefined, masked = false) => ({ key: keyName, dataClass: 'text' as const, masked, ...(masked ? { maskedBy: 'request' as const } : value === undefined ? {} : { value }) });
const nodeOf = (type: string, id: string, properties: ReturnType<typeof prop>[]): GraphNode => ({ ref: { sourceId: SOURCE, entityType: type, stableId: id }, display: { title: id, type }, properties, qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const reading = (nodes: GraphNode[]): SummaryReading => ({ nodes, edges: [], unresolved: 0, uncounted: 0, omitted: false, notRetrieved: { quality: 'exact', value: 0, scope: 'input' } });

const LIMITS: CeilingLimits = { steps: { setting: 'S', max: 12 }, pages: { setting: 'P', max: 20 }, references: { setting: 'R', max: 100 }, concurrentReads: { setting: 'C', max: 2 }, hops: { setting: 'H', max: 4 }, rows: { setting: 'W' } };
const CEILINGS: HostCeilings = { steps: 4, reads: 6, pages: 5, concurrentReads: 1, references: 100, hops: 4 };

interface Setup {
  readonly nodes: readonly GraphNode[];
  readonly roles?: ReadonlyMap<string, ScreeningRoles>;
  readonly watchlists?: WatchlistsCapability;
  readonly mask?: boolean;
}

const ROLES_A = new Map<string, ScreeningRoles>([['alpha', { names: ['nm'], identifiers: [{ property: 'tg', kind: 'serialtag' }] }]]);
const ROLES_B = new Map<string, ScreeningRoles>([['beta', { names: ['moniker', 'alias'], identifiers: [{ property: 'code', kind: 'serialtag' }] }]]);

function rig(setup: Setup) {
  const events: AuditEvent[] = [];
  const reads: ElementRefs[] = [];
  const recorded: ScreeningRun[] = [];
  const request = {
    principalId: 'p-1',
    principalRole: 'investigator',
    previewOn: true,
    traceId: 'tr-1',
    signal: new AbortController().signal,
    audit: { record: async () => undefined },
    investigationReadable: async () => undefined,
    askSourceReadable: async () => undefined,
    readElements: async (_scope: unknown, refs: ElementRefs) => {
      reads.push(refs);
      const wanted = new Set(refs.entities.map((entity) => entity.stableId));
      return reading(setup.nodes.filter((node) => wanted.has(node.ref.stableId)));
    },
  } as unknown as ExtensionRequest;
  const watchlists = setup.watchlists ?? capability();
  const dispatch = createHostDispatch({
    request,
    scope: { sourceId: SOURCE, investigationId: INVESTIGATION, mask: setup.mask ?? false },
    durable: () => ({ record: async (event) => void events.push(event) }),
    ceilings: CEILINGS,
    limits: LIMITS,
    newId: () => 'id-1',
  });
  dispatch.addTool(screenListTool({ watchlists, roles: setup.roles ?? ROLES_A, record: (run) => (recorded.push(run), `scr-${recorded.length}`), signal: request.signal }));
  return { dispatch, events, reads, recorded, watchlists };
}

const stepOf = (event: { readonly detail?: unknown } | undefined) => parseAuditDetail(event?.detail).step;
const alpha = (id: string, properties: ReturnType<typeof prop>[]) => nodeOf('alpha', id, properties);

describe('the arguments of the tool are element references only', () => {
  it.each(['actor', 'investigationId', 'sourceId', 'mask', 'query', 'listIds', 'names', 'value'])('refuses a call that names %s before any read', async (field) => {
    const { dispatch, reads, recorded, events } = rig({ nodes: [] });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1')], [field]: 'x' }), control());
    expect(JSON.parse(text)).toEqual({ status: 'failed', code: 'invalid-arguments' });
    expect(reads).toHaveLength(0);
    expect(recorded).toHaveLength(0);
    expect(stepOf(events[0])).toMatchObject({ outcome: 'invalid-arguments' });
  });

  it('is of the screening kind and uses no starter factory', async () => {
    const tool = screenListTool({ watchlists: capability(), roles: ROLES_A, record: () => 'x', signal: new AbortController().signal });
    expect(tool.kind).toBe('screening');
    expect(tool.lists).toEqual([{ listId: 'list-one', sha256: 'c'.repeat(64) }]);
    expect(checkToolPolicy(policyToolOf(SCREEN_LIST_TOOL, tool), { operations: [], ceilings: CEILINGS })).toMatchObject({ ok: true, kind: 'screening', failures: [] });
  });
});

describe('what an element offers to compare', () => {
  it('compares only the mapped properties, each term alone, and finds the match without keeping a value', async () => {
    const element = alpha('a1', [prop('nm', LISTED_NAME), prop('tg', LISTED_ID), prop('unmapped', 'Brevik Tallow')]);
    const { dispatch, recorded, watchlists } = rig({ nodes: [element] });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(JSON.parse(text)).toMatchObject({ status: 'ok', output: { message: SCREEN_LIST_SENTENCE, screeningId: 'scr-1' } });
    expect((watchlists as ReturnType<typeof capability>).seen).toEqual([LISTED_NAME, LISTED_ID]);
    const [run] = recorded;
    expect(run?.elements).toHaveLength(1);
    expect(run?.elements[0]).toMatchObject({ key: key('alpha', 'a1'), state: 'screened', notCompared: [] });
    expect(run?.elements[0]?.matches.map((match) => match.term)).toEqual([{ kind: 'name', property: 'nm' }, { kind: 'identifier', property: 'tg', identifierKind: 'serialtag' }]);
    expect(JSON.stringify(run)).not.toContain(LISTED_NAME);
    expect(JSON.stringify(run)).not.toContain(LISTED_ID);
    expect(JSON.parse(text).output).not.toHaveProperty('matches');
  });

  it('says no match only for an element that was screened, and says so with no matches', async () => {
    const { dispatch, recorded } = rig({ nodes: [alpha('a1', [prop('nm', 'Nobody Atall'), prop('tg', 'QQ-1')])] });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(recorded[0]?.elements[0]).toMatchObject({ state: 'screened', matches: [] });
  });

  it('reads through the gate with the request, once for the elements, and from no other path', async () => {
    const { dispatch, reads } = rig({ nodes: [alpha('a1', [prop('nm', 'x y')])] });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(reads).toHaveLength(1);
    expect(reads[0]?.entities).toEqual([{ sourceId: SOURCE, entityType: 'alpha', stableId: 'a1' }]);
  });
});

describe('what cannot be screened is skipped with its reason and is never no match', () => {
  it('skips an element that did not resolve as unavailable, one reason for gone, denied or unreadable', async () => {
    const { dispatch, recorded, watchlists } = rig({ nodes: [alpha('a1', [prop('nm', LISTED_NAME)])] });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'gone')] }), control());
    expect(JSON.parse(text).status).toBe('ok');
    expect(text).not.toContain('Not resolved');
    expect(recorded[0]?.elements.map((element) => [element.key, element.state, element.skipReason])).toEqual([
      [key('alpha', 'a1'), 'screened', undefined],
      [key('alpha', 'gone'), 'skipped', 'unavailable'],
    ]);
    expect((watchlists as ReturnType<typeof capability>).seen).toEqual([LISTED_NAME]);
  });

  it('skips an element whose entity type has no screening roles, and one whose screening values are masked', async () => {
    const other = nodeOf('gamma', 'g1', [prop('nm', LISTED_NAME)]);
    const masked = alpha('a2', [prop('nm', undefined, true), prop('tg', undefined, true)]);
    const { dispatch, recorded, watchlists } = rig({ nodes: [other, masked], mask: true });
    await dispatch.dispatch(call({ elements: [key('gamma', 'g1'), key('alpha', 'a2')] }), control());
    expect(recorded[0]?.elements.map((element) => [element.state, element.skipReason])).toEqual([['skipped', 'no-roles'], ['skipped', 'masked']]);
    expect((watchlists as ReturnType<typeof capability>).seen).toEqual([]);
  });

  it('skips an element with nothing to compare (empty, no letter or digit) and one with only identifiers of a kind no list carries', async () => {
    const empty = alpha('a1', [prop('nm', '   '), prop('tg', '--')]);
    const kindless = alpha('a2', [prop('nm', undefined), prop('tg', 'QQ-9')]);
    const { dispatch, recorded } = rig({ nodes: [empty, kindless], watchlists: capability({ lists: [info('list-one', ['othertag'])] }) });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'a2')] }), control());
    expect(recorded[0]?.elements.map((element) => [element.state, element.skipReason])).toEqual([['skipped', 'nothing-to-compare'], ['skipped', 'no-list-for-kind']]);
  });

  it('screens in part when some terms were masked, too long or past the first ten, and lists what was not compared', async () => {
    const roles = new Map<string, ScreeningRoles>([['alpha', { names: ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'n9', 'n10', 'n11', 'n12'], identifiers: [{ property: 'tg', kind: 'serialtag' }, { property: 'tgb', kind: 'othertag' }] }]]);
    const names = Array.from({ length: 12 }, (_value, index) => prop(`n${index + 1}`, `Name Number ${index + 1}`));
    const element = alpha('a1', [...names, prop('tg', 'x'.repeat(257)), prop('tgb', 'AB-1')]);
    const { dispatch, recorded } = rig({ nodes: [element], roles });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    const [screened] = recorded[0]?.elements ?? [];
    expect(screened?.state).toBe('partly-screened');
    expect(screened?.notCompared).toEqual(expect.arrayContaining([{ reason: 'past-the-first-ten', count: 2 }, { reason: 'empty-or-too-long', count: 1 }, { reason: 'no-list-for-kind', count: 1 }]));
  });

  it('is partly screened, never plain no match, when one property is masked and another is compared', async () => {
    const element = alpha('a1', [prop('nm', 'Nobody Atall'), prop('tg', undefined, true)]);
    const { dispatch, recorded } = rig({ nodes: [element] });
    await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(recorded[0]?.elements[0]).toMatchObject({ state: 'partly-screened', notCompared: [{ reason: 'masked', count: 1 }], matches: [] });
  });

  it('refuses when no list is approved, and keeps nothing', async () => {
    const { dispatch, recorded } = rig({ nodes: [alpha('a1', [prop('nm', LISTED_NAME)])], watchlists: capability({ lists: [] }) });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(JSON.parse(text)).toEqual({ status: 'refused', code: 'no-list-loaded' });
    expect(recorded).toHaveLength(0);
  });
});

describe('the mask of the request', () => {
  it('skips every element whose screening values the gate masked, whatever the lists hold', async () => {
    const masked = alpha('a1', [prop('nm', undefined, true), prop('tg', undefined, true)]);
    const open = alpha('a2', [prop('nm', LISTED_NAME), prop('tg', LISTED_ID)]);
    const withMask = rig({ nodes: [masked, open], mask: true });
    await withMask.dispatch.dispatch(call({ elements: [key('alpha', 'a1')] }), control());
    expect(withMask.recorded[0]?.elements[0]).toMatchObject({ state: 'skipped', skipReason: 'masked' });
    expect((withMask.watchlists as ReturnType<typeof capability>).seen).toEqual([]);
  });
});

describe('the model hears only that screening ran', () => {
  it('returns the fixed sentence and an opaque ID, with no list, count or value, and stores the result apart', async () => {
    const element = alpha('a1', [prop('nm', LISTED_NAME)]);
    const { dispatch, recorded } = rig({ nodes: [element, alpha('a2', [prop('nm', undefined, true)])], mask: false });
    const text = await dispatch.dispatch(call({ elements: [key('alpha', 'a1'), key('alpha', 'a2')] }), control());
    for (const hidden of [LISTED_NAME, 'list-one', 'v3', 'sha', 'matches', 'skipped', 'count', 'entryId']) expect(text.toLowerCase()).not.toContain(hidden.toLowerCase());
    expect(JSON.parse(text)).toEqual({ status: 'ok', output: { message: SCREEN_LIST_SENTENCE, screeningId: 'scr-1' }, citations: [] });
    expect(recorded).toHaveLength(1);
  });
});

describe('the same suite on a second data model', () => {
  it('screens another entity type with other property names and the same results', async () => {
    const element = nodeOf('beta', 'b1', [prop('moniker', undefined), prop('alias', 'Quillon  Marrow'), prop('code', LISTED_ID)]);
    const { dispatch, recorded } = rig({ nodes: [element], roles: ROLES_B });
    await dispatch.dispatch(call({ elements: [key('beta', 'b1')] }), control());
    expect(recorded[0]?.elements[0]).toMatchObject({ entityType: 'beta', state: 'screened' });
    expect(recorded[0]?.elements[0]?.matches.map((match) => match.term)).toEqual([{ kind: 'identifier', property: 'code', identifierKind: 'serialtag' }]);
  });
});
