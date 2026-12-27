import { PATTERN_LIMITS, listedPatternSchema, patternListResponseSchema, savedPatternSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { codeOf, DEFINITION, jsonHeaders, OTHER_IDENTITY, patternApp, SAVED_PATTERN_MAPPING, type PatternApp } from '../testing/saved-pattern-rig.js';
import { createSavedPatternService } from './saved-pattern-service.js';

const [SOURCE] = SAVED_PATTERN_MAPPING.sources;
const declaredTypesOf = () => ({ entityTypes: new Set(SOURCE?.entities.map((entity) => entity.type)), relationshipTypes: new Set(SOURCE?.relationships.map((row) => row.type)) });
const HIDDEN: Hidden = { entityTypes: ['tool'] };

const stepTo = (relationship: string, arrivesAt: string) => ({ anchorType: 'maker', steps: [{ relationshipTypes: [relationship], direction: 'out', arrivesAt }] });
const TO_TOOL = stepTo('USES_TOOL', 'tool');
const TO_NOTHING = stepTo('LOCKS', 'cellar');

const send = (context: PatternApp, method: 'POST' | 'PUT' | 'DELETE' | 'GET', url: string, body?: unknown) =>
  context.app.inject({ method, url, ...(body === undefined ? {} : { headers: jsonHeaders, payload: JSON.stringify(body) }) });
const remove = (context: PatternApp, id: string, version: number) => context.app.inject({ method: 'DELETE', url: `/v1/patterns/${id}`, headers: { 'if-match': `"${version}"` } });
const run = (context: PatternApp, id: string) => context.app.inject({ method: 'POST', url: `/v1/patterns/${id}/run`, payload: {}, headers: { 'idempotency-key': '0192f000-0000-7000-8000-00000000aaaa' } });
const bodyOf = (name: string, over: Record<string, unknown> = {}) => ({ sourceId: 'demo', kind: 'definition', name, definition: DEFINITION, ...over });
const save = async (context: PatternApp, name: string, over: Record<string, unknown> = {}) => savedPatternSchema.parse((await send(context, 'POST', '/v1/patterns', bodyOf(name, over))).json());
const share = (context: PatternApp, id: string) => send(context, 'PUT', `/v1/patterns/${id}`, { expectedVersion: 1, visibility: 'shared' });
const list = async (context: PatternApp, query = 'sourceId=demo') => patternListResponseSchema.parse((await send(context, 'GET', `/v1/patterns?${query}`)).json());
const answerOf = (response: { statusCode: number; json(): unknown }) => {
  const body = response.json() as { error?: { traceId?: string } };
  if (body.error !== undefined) delete body.error.traceId;
  return { status: response.statusCode, body };
};

/** One store with three applications on it: the person while nothing was hidden, the same person once `tool` is, and another person who sees everything. */
async function rig() {
  const whole = await patternApp();
  const narrowed = await patternApp({ sharing: whole.store, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: HIDDEN }), declaredTypesOf });
  const other = await patternApp({ sharing: whole.store, identity: OTHER_IDENTITY });
  return { whole, narrowed, other };
}

describe('the list for a person with a hidden type', () => {
  it('shows the person’s own pattern that reaches it by name only, as unavailable for a type the source does not declare', async () => {
    const { whole, narrowed } = await rig();
    const held = await save(whole, 'Tool chain', { definition: TO_TOOL, anchor: { entityType: 'maker', stableId: 'm-1' } });
    const run = await save(whole, 'Tool run', { kind: 'preset-run', definition: undefined, presetId: 'shared-tools', params: {} });
    const plain = await save(whole, 'Links');
    const { items } = await list(narrowed);
    const byId = new Map(items.map((item) => [item.id, item]));
    for (const id of [held.id, run.id]) {
      const item = byId.get(id);
      // the answer was read with the contract's strict form of this kind, which has no room for what the pattern holds
      expect(item, 'the listed entry of a pattern that reaches a hidden type').toMatchObject({ kind: 'withheld', ownedByYou: true, availability: { status: 'unavailable' } });
    }
    expect(byId.get(held.id)?.availability).toEqual({ status: 'unavailable', reasons: [{ code: 'unknown-entity-type', path: ['steps', 0, 'arrivesAt'] }, { code: 'unknown-relationship-type', path: ['steps', 0, 'relationshipTypes', 0] }] });
    expect(byId.get(plain.id)).toMatchObject({ kind: 'definition', availability: { status: 'available' } });
    expect(JSON.stringify(items)).not.toMatch(/USES_TOOL|shared-tools|shared-attribute|m-1/);
    // the person who sees the whole source is answered as before
    expect((await list(whole)).items.map((item) => item.kind).sort()).toEqual(['definition', 'definition', 'preset-run']);
    expect(narrowed.executor.calls).toEqual([]);
  });

  it('answers a hidden type as one no source declares', async () => {
    const { whole, narrowed } = await rig();
    const hidden = await save(whole, 'To the hidden', { definition: TO_TOOL });
    const undeclared = await save(whole, 'To the hidden 2', { definition: DEFINITION });
    const row = whole.store.patternRows.find((candidate) => candidate.id === undeclared.id);
    Object.assign(row as object, { definition: TO_NOTHING });
    const { items } = await list(narrowed);
    const shapeOf = (id: string) => items.find((item) => item.id === id);
    expect(shapeOf(hidden.id)?.availability).toEqual(shapeOf(undeclared.id)?.availability);
    expect(shapeOf(hidden.id)?.kind).toBe(shapeOf(undeclared.id)?.kind);
  });

  it('leaves another person’s shared patterns that reach it out before the pages are made, so pages are full and the cursor comes from a listed one', async () => {
    const { narrowed, other } = await rig();
    const listed: string[] = [];
    // withheld and listed ones interleaved, with a run of withheld ones longer than a page
    for (const [index, reaches] of [false, true, false, true, true, true, false, false, true, false, true, true, true].entries()) {
      const pattern = await save(other, `Theirs ${index}`, reaches ? { definition: TO_TOOL } : {});
      await share(other, pattern.id);
      if (!reaches) listed.unshift(pattern.id);
    }
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    do {
      const found: Awaited<ReturnType<typeof list>> = await list(narrowed, `sourceId=demo&limit=2${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...found.items.map((item) => item.id));
      sizes.push(found.items.length);
      cursor = found.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual(listed);
    expect(sizes).toEqual([2, 2, 1]);
  });

  it('gives no next page when all that is left is withheld', async () => {
    const { narrowed, other } = await rig();
    for (const [name, definition] of [['Old', TO_TOOL], ['New', DEFINITION]] as const) await share(other, (await save(other, name, { definition })).id);
    expect(await list(narrowed, 'sourceId=demo&limit=1')).toMatchObject({ items: [{ name: 'New' }], nextCursor: null });
  });

  it('keeps the name of the person’s own withheld pattern taken and counts it toward the limit of the source', async () => {
    const { whole, narrowed } = await rig();
    await save(whole, 'Tool chain', { definition: TO_TOOL });
    expect(answerOf(await send(narrowed, 'POST', '/v1/patterns', bodyOf('Tool chain')))).toEqual(answerOf(await send(whole, 'POST', '/v1/patterns', bodyOf('Tool chain'))));
    expect(whole.store.patternRows).toHaveLength(1);
    const [row] = whole.store.patternRows;
    for (let index = 1; index < PATTERN_LIMITS.patternsPerSource; index += 1) whole.store.patternRows.push({ ...(row as NonNullable<typeof row>), id: `0192f000-0000-7000-9000-${String(index).padStart(12, '0')}`, name: `Held ${index}` });
    expect(codeOf(await send(narrowed, 'POST', '/v1/patterns', bodyOf('One more')))).toBeDefined();
    expect(whole.store.patternRows).toHaveLength(PATTERN_LIMITS.patternsPerSource);
  });

  it('does not withhold a pattern that is unavailable for another reason', async () => {
    const { whole, narrowed } = await rig();
    const pattern = await save(whole, 'Old property', { definition: { anchorType: 'maker', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', conditions: [{ on: 'neighbor', property: 'tier', op: 'eq', value: { kind: 'text', value: 'x' } }] }] } });
    const row = whole.store.patternRows.find((candidate) => candidate.id === pattern.id);
    Object.assign(row as object, { definition: { anchorType: 'maker', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', conditions: [{ on: 'neighbor', property: 'makerId', op: 'eq', value: { kind: 'text', value: 'x' } }] }] } });
    const [item] = (await list(narrowed)).items;
    expect(listedPatternSchema.parse(item)).toMatchObject({ kind: 'definition', availability: { status: 'unavailable', reasons: [{ code: 'not-filterable' }] } });
  });

  it('withholds a pattern that names a property the source does not declare, as it does one that names such a type', async () => {
    const { whole, narrowed } = await rig();
    const pattern = await save(whole, 'Old property', { definition: { anchorType: 'maker', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', conditions: [{ on: 'neighbor', property: 'tier', op: 'eq', value: { kind: 'text', value: 'x' } }] }] } });
    const row = whole.store.patternRows.find((candidate) => candidate.id === pattern.id);
    Object.assign(row as object, { definition: { anchorType: 'maker', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', conditions: [{ on: 'neighbor', property: 'gone', op: 'eq', value: { kind: 'text', value: 'x' } }] }] } });
    const [item] = (await list(narrowed)).items;
    expect(listedPatternSchema.parse(item)).toMatchObject({ kind: 'withheld', availability: { status: 'unavailable', reasons: [{ code: 'unknown-property' }] } });
  });
});

describe('direct requests about a withheld pattern', () => {
  const asRows = (context: PatternApp) => JSON.stringify([context.store.patternRows, context.store.patternEvents]);

  it.each([
    ['a definition', { definition: TO_TOOL }, { definition: TO_NOTHING }],
    ['a preset', { kind: 'preset-run', definition: undefined, presetId: 'shared-tools', params: {} }, { kind: 'preset-run', definition: undefined, presetId: 'no-such', params: {} }],
  ])('refuses saving %s outside the view as one naming nothing declared, writes nothing and records the hidden one as denied', async (_name, hidden, undeclared) => {
    const { narrowed } = await rig();
    const [asked, unknown] = [await send(narrowed, 'POST', '/v1/patterns', bodyOf('A', hidden)), await send(narrowed, 'POST', '/v1/patterns', bodyOf('A', undeclared))];
    expect(answerOf(asked)).toEqual(answerOf(unknown));
    expect(codeOf(asked)).toBe('INVALID_REQUEST');
    expect(narrowed.store.patternRows).toEqual([]);
    expect(narrowed.audit.events.map((event) => [event.action, event.result])).toEqual([['pattern.save', 'denied']]);
  });

  it('refuses a change of a listed pattern to a definition outside the view, and writes nothing', async () => {
    const { whole, narrowed } = await rig();
    const pattern = await save(whole, 'Links');
    const before = asRows(whole);
    const changed = await send(narrowed, 'PUT', `/v1/patterns/${pattern.id}`, { expectedVersion: 1, definition: TO_TOOL });
    expect(codeOf(changed)).toBe('INVALID_REQUEST');
    expect(asRows(whole)).toBe(before);
  });

  it('answers a change or a copy of the person’s own withheld pattern as not found, a run as unavailable with no read, and deletes it', async () => {
    const { whole, narrowed } = await rig();
    const pattern = await save(whole, 'Tool chain', { definition: TO_TOOL });
    const before = asRows(whole);
    for (const body of [{ expectedVersion: 1, name: 'Renamed' }, { expectedVersion: 1, definition: DEFINITION }, { expectedVersion: 1, visibility: 'shared' }, { expectedVersion: 1, anchor: null }, { expectedVersion: 7, name: 'Stale' }]) {
      expect(codeOf(await send(narrowed, 'PUT', `/v1/patterns/${pattern.id}`, body)), JSON.stringify(body)).toBe('NOT_FOUND');
    }
    expect(codeOf(await send(narrowed, 'POST', `/v1/patterns/${pattern.id}/copy`))).toBe('NOT_FOUND');
    const answered = await run(narrowed, pattern.id);
    const [listedNow] = (await list(narrowed)).items;
    expect(answered.json()).toEqual(listedNow?.availability);
    expect(asRows(whole)).toBe(before);
    expect(narrowed.executor.calls).toEqual([]);
    const deleted = await remove(narrowed, pattern.id, 1);
    expect(deleted.statusCode).toBe(200);
    expect(Object.keys(deleted.json() as object).sort()).toEqual(['deletedAt', 'id', 'purgeAfter', 'version']);
    expect((await list(narrowed)).items).toEqual([]);
  });

  it('answers every request about another person’s withheld shared pattern as not found, with nothing written or read', async () => {
    const { narrowed, other } = await rig();
    const pattern = await save(other, 'Theirs', { definition: TO_TOOL });
    await share(other, pattern.id);
    const before = asRows(other);
    const answers = [
      await send(narrowed, 'POST', `/v1/patterns/${pattern.id}/copy`),
      await run(narrowed, pattern.id),
      await send(narrowed, 'PUT', `/v1/patterns/${pattern.id}`, { expectedVersion: 2, name: 'Mine now' }),
      await remove(narrowed, pattern.id, 2),
    ];
    expect(answers.map(codeOf)).toEqual(['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND']);
    expect(narrowed.audit.events.map((event) => [event.action, event.result])).toEqual([['pattern.copy', 'denied'], ['pattern.run', 'denied'], ['pattern.change', 'denied'], ['pattern.delete', 'denied']]);
    expect(asRows(other)).toBe(before);
    expect(narrowed.executor.calls).toEqual([]);
  });
});

describe('a copy, judged as the pattern is read and again as the store copies it', () => {
  async function copied(readDefinition: Record<string, unknown>, heldDefinition: Record<string, unknown>) {
    const { whole } = await rig();
    await save(whole, 'Links');
    const [stored] = whole.store.patternRows;
    if (stored === undefined) throw new Error('nothing was saved');
    const judged: boolean[] = [];
    const store = {
      readRunnablePattern: () => Promise.resolve({ ...stored, definition: readDefinition }),
      copyPattern: (command: { readonly accept: (row: typeof stored) => boolean }) => {
        judged.push(command.accept({ ...stored, definition: heldDefinition }));
        return Promise.resolve({ outcome: 'refused' });
      },
    };
    const audit = { record: () => Promise.resolve() };
    const logger = { warn: () => undefined };
    const policy = restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: HIDDEN });
    const access = createSourceAccess({ durableAudit: audit, mapping: SAVED_PATTERN_MAPPING, seams: { policy, audit }, declaredTypesOf, logger });
    const service = createSavedPatternService({ store, mapping: SAVED_PATTERN_MAPPING, access, logger } as unknown as Parameters<typeof createSavedPatternService>[0]);
    const code = await service.copy({ traceId: 'tr-copy', principal: LOCAL_IDENTITY.principal, id: stored.id }).then(
      () => 'answered',
      (error: unknown) => (error instanceof AppError ? error.code : 'failed'),
    );
    return { code, judged };
  }

  it('asks the store for no copy of a pattern that is withheld as it is read', async () => {
    expect(await copied(TO_TOOL, TO_TOOL)).toEqual({ code: 'NOT_FOUND', judged: [] });
  });

  it('has the store refuse a pattern that is withheld by the time it is copied, and answers it as not found', async () => {
    expect(await copied(DEFINITION, TO_TOOL)).toEqual({ code: 'NOT_FOUND', judged: [false] });
  });
});

describe('the stored starting entity for a person with a hidden type', () => {
  const ANCHOR = { entityType: 'maker', stableId: 'm-1' };
  const anchorsStored = (context: PatternApp) => context.store.patternRows.map((row) => row.anchorStableId);

  it('is in no answer of the list, a change or a copy, and stays stored', async () => {
    const { whole, narrowed } = await rig();
    const held = await save(whole, 'Held', { anchor: ANCHOR });
    const listed = await list(narrowed);
    expect(listed.items).toMatchObject([{ id: held.id, anchor: null, askForStartingEntity: false }]);
    const renamed = savedPatternSchema.parse((await send(narrowed, 'PUT', `/v1/patterns/${held.id}`, { expectedVersion: 1, name: 'Renamed' })).json());
    expect([renamed.anchor, renamed.askForStartingEntity]).toEqual([null, false]);
    const copy = savedPatternSchema.parse((await send(narrowed, 'POST', `/v1/patterns/${held.id}/copy`)).json());
    expect(copy.anchor).toBeNull();
    expect(anchorsStored(narrowed)).toEqual(['m-1', 'm-1']);
    expect(JSON.stringify([listed, renamed, copy])).not.toContain('m-1');
    // the person who sees the whole source is answered it as before
    expect((await list(whole)).items.map((item) => (item.kind === 'withheld' ? item.kind : item.anchor))).toEqual([ANCHOR, ANCHOR]);
  });

  it('is not answered to the person who just sent it', async () => {
    const { narrowed } = await rig();
    const made = await save(narrowed, 'Mine', { anchor: ANCHOR });
    expect([made.anchor, made.askForStartingEntity]).toEqual([null, false]);
    expect(anchorsStored(narrowed)).toEqual(['m-1']);
  });

  it('is what a run starts from, asked of the source as the same entity sent with the run', async () => {
    const { whole, narrowed } = await rig();
    const held = await save(whole, 'Held', { anchor: ANCHOR });
    const post = (payload: object, key: string) => narrowed.app.inject({ method: 'POST', url: `/v1/patterns/${held.id}/run`, payload, headers: { 'idempotency-key': key } });
    const fromStored = await post({}, '0192f000-0000-7000-8000-00000000bbbb');
    const first = narrowed.executor.calls.splice(0).map((call) => [call.templateId, call.parameters]);
    const fromSent = await post({ anchor: ANCHOR }, '0192f000-0000-7000-8000-00000000cccc');
    expect(narrowed.executor.calls.map((call) => [call.templateId, call.parameters])).toEqual(first);
    expect(first.length).toBeGreaterThan(0);
    expect(fromStored.statusCode).toBe(fromSent.statusCode);
  });
});
