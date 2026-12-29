import { rmSync } from 'node:fs';
import { REVEAL_MARKER_HEADER } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, AuditSink, PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { NO_DEGREE_VERDICTS } from '../source-test/usability.js';
import { DONE, ROUTE_TO_W1 } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { FUZZ_ENTITIES, FUZZ_SOURCE, FUZZ_TEXT, FUZZ_TIGHT_SOURCE, FUZZ_TWIN_SOURCE, fuzzMappingOf, respond, startFuzzRig } from '../testing/fuzz-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { grantedOn, maskingPolicy, revealingPolicy } from '../testing/masking-policy.js';
import { READ_CASES, SENTINEL_PII, sentinelsIn, withSentinels } from '../testing/masking-sweep.js';
import { MASKED_ROUTES, SOURCE_FROM } from './floor.js';
import { SENSITIVE_ACCESS_ACTION } from './reveal.js';

const MAPPING = fuzzMappingOf(FUZZ_ENTITIES.map((entity) => (entity.type === 'widget' ? { ...entity, pii: SENTINEL_PII, filterable: ['ownerName'], sortable: ['ownerName'] } : entity)));
const SOURCES = [FUZZ_SOURCE, FUZZ_TWIN_SOURCE, FUZZ_TIGHT_SOURCE];

/** An Investigator with a grant for every source, and the sensitive-properties grant for those named. */
const holding = (...sensitive: string[]): Principal => ({ ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: SOURCES.map((sourceId) => ({ sourceId, viewSensitive: sensitive.includes(sourceId) })) });

type Case = (typeof READ_CASES)[number];

const MARKED_CONDITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['USES'], direction: 'out', arrivesAt: 'phone' }, { relationshipTypes: ['USES'], direction: 'in', arrivesAt: 'widget', conditions: [{ on: 'neighbor', property: 'ownerName', op: 'eq', value: { kind: 'text', value: 'Zqxname Sentinelsurname' } }] }] };
const WIDGET_ANCHOR = { entityType: 'widget', stableId: 'W-1' };
const WIDGET_PHONE = '+1-212-555-0100';
const FROM_GADGET = { sourceId: FUZZ_SOURCE, ref: { entityType: 'gadget', stableId: 'GD-P' }, neighborTypes: ['widget'] };

/** The reads of the sweep, with those of the routes it drives in another way, and the reads that order or filter by a marked property. */
const CASES: readonly Case[] = [
  ...READ_CASES,
  { name: 'expand ordered by a marked property', method: 'POST', url: '/v1/graph/expand', body: { ...FROM_GADGET, rank: { on: 'neighbor', property: 'ownerName', order: 'asc' } }, shows: true },
  { name: 'expand filtered by a marked property', method: 'POST', url: '/v1/graph/expand', body: { ...FROM_GADGET, filters: [{ on: 'neighbor', property: 'ownerName', op: 'eq', value: { kind: 'text', value: 'Zqxname Sentinelsurname' } }] }, shows: true },
  { name: 'template run', method: 'POST', url: '/v1/templates/linked-gadgets/run', body: { sourceId: FUZZ_SOURCE, params: { ref: { entityType: 'widget', stableId: 'W-1' } } }, shows: true },
  { name: 'search by a marked property', method: 'POST', url: '/v1/search/entities', body: { sourceId: FUZZ_SOURCE, text: 'Owner 1', entityTypes: ['widget'] }, shows: false },
  { name: 'validate a condition on a marked property', method: 'POST', url: '/v1/patterns/validate', body: { sourceId: FUZZ_SOURCE, definition: MARKED_CONDITION }, shows: false },
  { name: 'preview a condition on a marked property', method: 'POST', url: '/v1/patterns/preview', body: { sourceId: FUZZ_SOURCE, definition: MARKED_CONDITION }, shows: false },
  { name: 'run a condition on a marked property', method: 'POST', url: '/v1/patterns/run', body: { sourceId: FUZZ_SOURCE, definition: MARKED_CONDITION, anchor: WIDGET_ANCHOR }, shows: false },
];

async function appFor(person: Principal | (() => Principal), policy: PolicyProvider = createRolePolicy({ reveal: true }), fails: boolean | (() => boolean) = false) {
  const events: AuditEvent[] = [];
  const sink: AuditSink = {
    record: (event) => ((typeof fails === 'function' ? fails() : fails) && event.action === SENSITIVE_ACCESS_ACTION ? Promise.reject(new Error('the store refused the event')) : (events.push(event), Promise.resolve())),
  };
  const seams: Partial<Seams> = { ...communitySeams(), policy, principals: { resolve: () => Promise.resolve(typeof person === 'function' ? person() : person) }, audit: sink, readAudit: sink, privilegedAudit: sink };
  const rig = await startFuzzRig({ mapping: MAPPING, seams, degreeVerdicts: NO_DEGREE_VERDICTS, respond: async (call) => (call.templateId.startsWith('degree-preview') ? { status: 'rows', rows: [{ c0: 3, c1: 2 }] } : withSentinels(await respond(call))) });
  let keys = 0;
  const send = async (read: Case, mask: unknown, key?: string) => {
    const before = rig.executor.calls.length;
    const response =
      read.method === 'GET'
        ? await rig.app.inject({ method: 'GET', url: mask === undefined ? read.url : `${read.url}?mask=${String(mask)}` })
        : await rig.app.inject({ method: 'POST', url: read.url, payload: JSON.stringify({ ...read.body, ...(mask === undefined ? {} : { mask }) }), headers: { 'content-type': 'application/json', 'idempotency-key': key ?? `reveal-sweep-key-${String((keys += 1))}` } });
    const code = response.statusCode < 400 ? 'served' : ((JSON.parse(response.body) as { readonly error?: { readonly code?: string } }).error?.code ?? String(response.statusCode));
    return { code, body: response.body, marked: sentinelsIn(read.name, response.body).length, reads: rig.executor.calls.length - before };
  };
  return { rig, send, events };
}

const outcome = ({ code, marked, body }: { readonly code: string; readonly marked: number; readonly body: string }) => ({ code, marked, bullets: body.includes('•') });

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

describe('every read of a source, by a person who may reveal on it', () => {
  it('answers an explicit reveal request as it answers a person no policy masks, after one event, and nothing else unmasked', async () => {
    const open = await appFor(holding(...SOURCES), maskingPolicy(() => false));
    const holder = await appFor(holding(FUZZ_SOURCE));
    let shown = 0;
    for (const read of CASES) {
      const unmasked = await open.send(read, false);
      holder.events.length = 0;
      const revealed = await holder.send(read, false);
      expect(outcome(revealed), read.name).toEqual(outcome(unmasked));
      expect(revealed.body, read.name).not.toContain('•');
      expect(holder.events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION), read.name).toHaveLength(1);
      expect(holder.events[0]?.action, read.name).toBe(SENSITIVE_ACCESS_ACTION);
      if (revealed.marked > 0) shown += 1;
      for (const mask of [undefined, true]) {
        holder.events.length = 0;
        expect((await holder.send(read, mask)).marked, `${read.name}, mask ${String(mask)}`).toBe(0);
        expect(holder.events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION)).toEqual([]);
      }
    }
    // the sweep can fail: the marked values are in the answers of most of the reads that return properties
    expect(shown).toBeGreaterThanOrEqual(8);
  }, 60_000);

  it('shows nothing of a marked value to a person whose grant is on another source, and notes each explicit request as denied', async () => {
    const other = await appFor(holding(FUZZ_TWIN_SOURCE));
    for (const read of CASES) {
      other.events.length = 0;
      expect((await other.send(read, false)).marked, read.name).toBe(0);
      expect(other.events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION).map((event) => event.result), read.name).toEqual(['denied']);
    }
  }, 60_000);

  it('reads nothing and answers no value when the event cannot be stored', async () => {
    const holder = await appFor(holding(FUZZ_SOURCE), createRolePolicy({ reveal: true }), true);
    for (const read of CASES) {
      expect(await holder.send(read, false), read.name).toMatchObject({ code: 'AUDIT_UNAVAILABLE', marked: 0, reads: 0 });
    }
  }, 60_000);

  it('accepts a condition on a marked property only under the reveal', async () => {
    const holder = await appFor(holding(FUZZ_SOURCE));
    for (const read of CASES.filter((each) => each.name.endsWith('a condition on a marked property'))) {
      const accepted = (answer: { readonly code: string; readonly body: string }) => answer.code === 'served' && !answer.body.includes('"status":"invalid"');
      expect(accepted(await holder.send(read, false)), read.name).toBe(true);
      expect(accepted(await holder.send(read, undefined)), read.name).toBe(false);
    }
  });

  it('orders and filters an expansion by a marked property only under the reveal', async () => {
    const holder = await appFor(holding(FUZZ_SOURCE));
    const other = await appFor(holding(FUZZ_TWIN_SOURCE));
    const marked = CASES.filter((each) => each.name.startsWith('expand ') && each.name.endsWith('by a marked property'));
    expect(marked).toHaveLength(2);
    for (const read of marked) {
      expect((await holder.send(read, false)).code, read.name).toBe('served');
      // a ranked read may count the degree first; nothing of a value is read or answered
      expect(await holder.send(read, undefined), read.name).toMatchObject({ code: 'INVALID_REQUEST', marked: 0 });
      expect(await other.send(read, false), read.name).toMatchObject({ code: 'INVALID_REQUEST', marked: 0 });
    }
  });

  it('answers a cursor of one side of the reveal as invalid on the other', async () => {
    const holder = await appFor(holding(FUZZ_SOURCE));
    const search: Case = { name: 'search', method: 'POST', url: '/v1/search/entities', body: { sourceId: FUZZ_SOURCE, text: FUZZ_TEXT }, shows: true };
    const cursorOf = async (mask: boolean | undefined) => {
      const answer = JSON.parse((await holder.send(search, mask)).body) as Readonly<Record<'related' | 'evidence', { readonly nextCursor?: string }>>;
      const group = (['related', 'evidence'] as const).find((each) => answer[each].nextCursor !== undefined);
      if (group === undefined) throw new Error('the search has no further page');
      return { group, cursor: answer[group].nextCursor };
    };
    const more = (page: { readonly group: string; readonly cursor: string | undefined }, mask: boolean | undefined) => holder.send({ name: 'more', method: 'POST', url: '/v1/search/entities/more', body: { sourceId: FUZZ_SOURCE, text: FUZZ_TEXT, ...page }, shows: true }, mask);
    const revealed = await cursorOf(false);
    const masked = await cursorOf(undefined);
    expect((await more(revealed, false)).code).toBe('served');
    expect((await more(masked, undefined)).code).toBe('served');
    expect((await more(revealed, undefined)).code).toBe('CURSOR_INVALIDATED');
    expect((await more(masked, false)).code).toBe('CURSOR_INVALIDATED');
  });
});

describe('a request the reveal has to follow', () => {
  it('is refused for a mask of another kind, with nothing on record', async () => {
    const holder = await appFor(holding(FUZZ_SOURCE));
    for (const read of CASES) {
      holder.events.length = 0;
      expect((await holder.send(read, 'no')).code, read.name).toBe('INVALID_REQUEST');
      expect(holder.events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION), read.name).toEqual([]);
    }
  });

  it('finds an entity by a raw value of a keyed type only under the reveal', async () => {
    const holder = await appFor(holding(FUZZ_SOURCE));
    const byValue: Case = { name: 'entity by a keyed value', method: 'POST', url: '/v1/entities/lookup', body: { sourceId: FUZZ_SOURCE, value: { entityType: 'phone', value: WIDGET_PHONE } }, shows: true };
    expect((await holder.send(byValue, false)).code).toBe('served');
    expect((await holder.send(byValue, undefined))).toMatchObject({ code: 'INVALID_REQUEST', reads: 0 });
  });

  it('never hands a stored answer with values to a request that is no longer permitted them', async () => {
    let person = holding(FUZZ_SOURCE);
    let failing = false;
    const holder = await appFor(() => person, createRolePolicy({ reveal: true }), () => failing);
    const run: Case = { name: 'template run', method: 'POST', url: '/v1/templates/linked-gadgets/run', body: { sourceId: FUZZ_SOURCE, params: { ref: { entityType: 'widget', stableId: 'W-1' } } }, shows: true };
    const KEY = 'one-key-for-every-repeat';
    const first = await holder.send(run, false, KEY);
    expect(first.code).toBe('served');
    expect(await holder.send(run, false, KEY)).toMatchObject({ code: 'served', body: first.body, reads: 0 });
    expect((await holder.send(run, undefined, KEY)).code).toBe('CONFLICT');
    failing = true;
    expect(await holder.send(run, false, KEY)).toMatchObject({ code: 'AUDIT_UNAVAILABLE', marked: 0, reads: 0 });
    failing = false;
    person = { ...holding(), grantsVersion: 1 };
    expect(await holder.send(run, false, KEY)).toMatchObject({ code: 'CONFLICT', marked: 0, reads: 0 });
  });
});

describe('a pattern run by its ID', () => {
  const DEFINITION_RUN = { anchorType: 'widget', steps: [{ relationshipTypes: ['USES'], direction: 'out', arrivesAt: 'phone' }] };
  const SAVER = '0192f000-0000-7000-8000-0000000000a1';

  it('is revealed and denied by the source of the pattern, a shared one of another person included, and noted nowhere for one there is not', async () => {
    let person = { ...holding(), id: SAVER };
    let failing = false;
    const app = await appFor(() => person, createRolePolicy({ reveal: true }), () => failing);
    const saved: string[] = [];
    for (const sourceId of [FUZZ_SOURCE, FUZZ_TWIN_SOURCE]) {
      const made = await app.rig.app.inject({ method: 'POST', url: '/v1/patterns', payload: JSON.stringify({ sourceId, kind: 'definition', name: `Uses on ${sourceId}`, definition: DEFINITION_RUN }), headers: { 'content-type': 'application/json' } });
      const { id, version } = JSON.parse(made.body) as { readonly id: string; readonly version: number };
      const shared = await app.rig.app.inject({ method: 'PUT', url: `/v1/patterns/${id}`, payload: JSON.stringify({ expectedVersion: version, visibility: 'shared' }), headers: { 'content-type': 'application/json' } });
      expect(shared.statusCode, shared.body).toBe(200);
      saved.push(id);
    }
    person = holding(FUZZ_SOURCE);
    const run = async (id: string) => {
      app.events.length = 0;
      const answer = await app.send({ name: 'saved run', method: 'POST', url: `/v1/patterns/${id}/run`, body: { anchor: WIDGET_ANCHOR }, shows: true }, false);
      return { ...answer, noted: app.events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION).map((event) => `${event.result} ${String(event.sourceId)}`) };
    };
    const [own = '', other = ''] = saved;
    expect(await run(own)).toMatchObject({ code: 'served', noted: ['success demo'] });
    expect(await run(other)).toMatchObject({ code: 'served', marked: 0, noted: ['denied twin'] });
    expect(await run('0192f000-0000-7000-8000-0000000000ff')).toMatchObject({ code: 'NOT_FOUND', noted: [] });
    failing = true;
    expect(await run(own)).toMatchObject({ code: 'AUDIT_UNAVAILABLE', marked: 0, reads: 0 });
  });
});

describe('a request that names two sources', () => {
  it('permits nothing and is refused as before', async () => {
    const holder = await appFor(holding(...SOURCES));
    const answer = await holder.send({ name: 'two sources', method: 'POST', url: '/v1/graph/read-refs', body: { sourceId: FUZZ_SOURCE, entities: [{ sourceId: FUZZ_TWIN_SOURCE, entityType: 'widget', stableId: 'W-1' }], edges: [] }, shows: true }, false);
    expect(answer).toMatchObject({ code: 'SOURCE_MISMATCH', marked: 0 });
    expect(holder.events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION)).toEqual([]);
  });
});

describe('the routes that take mask', () => {
  it('each say how their source is found', () => {
    expect(Object.keys(SOURCE_FROM).sort()).toEqual(Object.keys(MASKED_ROUTES).sort());
    for (const [route, from] of Object.entries(SOURCE_FROM)) expect(from === 'body', route).toBe(MASKED_ROUTES[route] === 'body' && !['approval', 'pattern', 'investigation', 'body-investigation'].includes(from));
  });
});

/**
 * The kinds of copy asked again elsewhere, each with its own rig: an evidence pack (`ee/evidence/src/pack-reveal.test.ts`), the checked list of an agent run (`profile/ee-ai-reveal.test.ts`), the approval of an outside lookup
 * (`lookup/send.test.ts`) and a screening (`ee/ask/src/assistant/screening-masked.test.ts`).
 */
describe('the copies made under a reveal, once the grant that permitted it is gone', () => {
  const VALUE = 'Zed Marker';

  it('does not send the stored reply of a pattern run made with values again', async () => {
    let person: Principal = holding(FUZZ_SOURCE);
    const app = await appFor(() => person);
    const run: Case = { name: 'run a pattern', method: 'POST', url: '/v1/patterns/run', body: { sourceId: FUZZ_SOURCE, definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['USES'], direction: 'out', arrivesAt: 'phone' }] }, anchor: WIDGET_ANCHOR }, shows: true };
    const key = 'reveal-sweep-replayed-run';
    const made = await app.send(run, false, key);
    expect(made).toMatchObject({ code: 'served' });
    expect(made.marked).toBeGreaterThan(0);
    // sent again from what was stored: nothing is read
    expect(await app.send(run, false, key)).toMatchObject({ code: 'served', marked: made.marked, reads: 0 });
    person = { ...holding(), grantsVersion: 2 };
    expect(await app.send(run, false, key)).toMatchObject({ code: 'CONFLICT', marked: 0, reads: 0 });
  });
  const sentence = (cite: string) => `{"sentences":[{"text":"Widget ${VALUE} W-1 is listed.","cites":["${cite}"]}]}`;

  it('each held a value while the grant stood, none gives one afterwards, and no log line or event ever held one', async () => {
    let person: Principal = { ...LOCAL_PRINCIPAL, ...grantedOn(true) };
    const events: AuditEvent[] = [];
    const lines: string[] = [];
    const sink: AuditSink = { record: (event) => Promise.resolve(void events.push(event)) };
    const principals = { resolve: () => Promise.resolve(person), current: () => Promise.resolve(person), again: () => Promise.resolve(person) };
    const rig = await startDeliveryRig({ sink }, { policy: revealingPolicy(), principals, auditMember: sink, name: (id) => `${VALUE} ${id}`, logLines: lines, gateLogLines: lines });
    const marker = { [REVEAL_MARKER_HEADER]: '6f1c3a52-9d2e-4a58-9a57-0f4a1c2b3d4e' };
    const ask = (url: string) => rig.app.inject({ method: 'GET', url, headers: marker });

    // each copy is made with the values: a turn of the assistant, an export file and its stored reply, a drafted summary, its stored reply and the notes it is saved to
    rig.stub.script(ROUTE_TO_W1, DONE, sentence('r1'));
    const turn = await rig.turn('Which of these is listed?', { mask: false });
    expect(turn.statusCode, turn.body).toBe(200);
    await rig.threadWritten(1);
    const exportAgain = () => rig.post(`/v1/investigations/${rig.investigationId}/exports`, { kind: 'view', format: 'json', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], mask: false }, { 'idempotency-key': 'reveal-copies-export' });
    const made = await exportAgain();
    expect(made.statusCode, made.body).toBe(201);
    rig.stub.script(sentence('n1'));
    const draftAgain = () => rig.summary('reveal-copies-summary');
    const { summaryToken } = (await draftAgain()).json<{ readonly summaryToken: string }>();
    const download = `/v1/exports/${made.json<{ readonly id: string }>().id}/download`;
    expect((await rig.copy(summaryToken, 1, { mask: false })).statusCode).toBe(200);

    const copies = {
      thread: () => ask(`${rig.threadUrl}?mask=false`),
      exportFile: () => ask(`${download}?mask=false`),
      exportReply: exportAgain,
      summaryReply: draftAgain,
      copyToNotes: () => rig.copy(summaryToken, 2, { mask: false }),
      notes: () => ask(rig.notesUrl),
    };
    const answers = async () => {
      const found: Record<string, readonly [number, 'with a value' | 'without']> = {};
      for (const [name, read] of Object.entries(copies)) {
        const answer = await read();
        found[name] = [answer.statusCode, answer.body.includes(VALUE) ? 'with a value' : 'without'];
      }
      return found;
    };

    // the reply to an export names the file and holds nothing of it
    expect(await answers()).toEqual({ thread: [200, 'with a value'], exportFile: [200, 'with a value'], exportReply: [201, 'without'], summaryReply: [200, 'with a value'], copyToNotes: [200, 'without'], notes: [200, 'with a value'] });
    person = { ...LOCAL_PRINCIPAL, ...grantedOn(false), grantsVersion: 2 };
    expect(await answers()).toEqual({ thread: [200, 'without'], exportFile: [403, 'without'], exportReply: [409, 'without'], summaryReply: [409, 'without'], copyToNotes: [403, 'without'], notes: [200, 'without'] });

    await rig.stop();
    expect(lines.length).toBeGreaterThan(0);
    expect(events.map((event) => event.action)).toContain('sensitive.access');
    expect(JSON.stringify([lines, events, rig.events])).not.toContain(VALUE);
    // the record of a model call keeps what was sent, values included: no route reads it, and it leaves with the retention period
    expect(JSON.stringify([rig.turnRuns, rig.summaryRuns])).toContain(VALUE);
  }, 60_000);

  it('leaves a copy made before the switch was on as it was made: masked', async () => {
    const person: Principal = { ...LOCAL_PRINCIPAL, ...grantedOn(true) };
    let switched = false;
    const before = createRolePolicy();
    const since = revealingPolicy();
    const now = () => (switched ? since : before);
    const policy: PolicyProvider = { authorizeSource: (request) => now().authorizeSource(request), decidePerson: async (request) => (await now().decidePerson?.(request)) ?? { allowed: false, reason: 'no-role' }, decideSource: async (request) => (await now().decideSource?.(request)) ?? { allowed: false, reason: 'no-role' } };
    const events: AuditEvent[] = [];
    const sink: AuditSink = { record: (event) => Promise.resolve(void events.push(event)) };
    const principals = { resolve: () => Promise.resolve(person), current: () => Promise.resolve(person), again: () => Promise.resolve(person) };
    const rig = await startDeliveryRig({ sink }, { policy, principals, auditMember: sink, name: (id) => `${VALUE} ${id}` });
    const ask = (url: string) => rig.app.inject({ method: 'GET', url, headers: { [REVEAL_MARKER_HEADER]: '6f1c3a52-9d2e-4a58-9a57-0f4a1c2b3d4e' } });

    rig.stub.script(ROUTE_TO_W1, DONE, sentence('r1'));
    expect((await rig.turn('Which of these is listed?', { mask: false })).statusCode).toBe(200);
    await rig.threadWritten(1);
    const made = await rig.post(`/v1/investigations/${rig.investigationId}/exports`, { kind: 'view', format: 'json', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], mask: false }, { 'idempotency-key': 'before-the-switch' });
    expect(made.statusCode, made.body).toBe(201);

    switched = true;
    // the person may reveal now, and a fresh read says so
    expect((await ask(`/v1/entities/demo/widget/W-1?mask=false`)).body).toContain(VALUE);
    const thread = await ask(`${rig.threadUrl}?mask=false`);
    const file = await ask(`/v1/exports/${made.json<{ readonly id: string }>().id}/download?mask=false`);
    expect([thread.statusCode, thread.body.includes(VALUE), file.statusCode, file.body.includes(VALUE)]).toEqual([200, false, 200, false]);
    await rig.stop();
  }, 60_000);
});
