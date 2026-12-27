import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { REVEAL_MARKER_HEADER } from '@neburyx/contracts';
import Fastify from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { replacePrincipal } from '../identity/request-principal.js';
import { parseMapping } from '../mapping/load.js';
import type { AuditEvent, AuditSink, PolicyProvider } from '../seams/seams.js';
import { selectiveWriter, startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { grantedOn, revealingPolicy } from '../testing/masking-policy.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { revealValuesOf } from './floor.js';
import { createRevealRecorder, SENSITIVE_ACCESS_ACTION } from './reveal.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const UNKNOWN = '0192f000-0000-7000-8000-0000000000ff';

/** The application with every route of the extension, one investigation of `demo` opened in it, and the events of its own writers in `events`. */
async function records(viewSensitive: boolean, fails = false) {
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: (event) => (fails && event.action === SENSITIVE_ACCESS_ACTION ? Promise.reject(new Error('the store refused the event')) : (events.push(event), Promise.resolve())) };
  const person = { ...LOCAL_PRINCIPAL, ...grantedOn(viewSensitive) };
  const rig = await startDeliveryRig(selectiveWriter(), { policy: revealingPolicy(), principals: { resolve: () => Promise.resolve(person) }, auditMember: sink });
  const reveals = async (url: string) => {
    events.length = 0;
    const response = await rig.get(url);
    return { status: response.statusCode, body: response.body, noted: events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION).map((event) => `${event.result} ${String(event.sourceId)}`) };
  };
  return { rig, reveals };
}

const routesOf = (investigationId: string): readonly string[] => [
  `/v1/assistant/investigations/${investigationId}/thread`,
  `/v1/investigations/${investigationId}/checked-list`,
  `/v1/investigations/${investigationId}/draft/ai-notes`,
  `/v1/investigations/${investigationId}/screenings/${UNKNOWN}`,
];

describe('a read of what is kept of an investigation, by a person who may reveal on its source', () => {
  it('is put on record for that source when it asks for values, and not otherwise', async () => {
    const { rig, reveals } = await records(true);
    for (const url of routesOf(rig.investigationId)) {
      expect((await reveals(`${url}?mask=false`)).noted, url).toEqual(['success demo']);
      expect((await reveals(url)).noted, url).toEqual([]);
      expect((await reveals(`${url}?mask=true`)).noted, url).toEqual([]);
    }
    await rig.stop();
  });

  it('is noted as denied for a person without the grant', async () => {
    const { rig, reveals } = await records(false);
    for (const url of routesOf(rig.investigationId)) expect((await reveals(`${url}?mask=false`)).noted, url).toEqual(['denied demo']);
    await rig.stop();
  });

  it('is answered as before, with nothing on record, for an investigation the person does not have', async () => {
    const { rig, reveals } = await records(true);
    for (const id of [UNKNOWN, 'not-an-id']) {
      for (const url of routesOf(id)) {
        const answer = await reveals(`${url}?mask=false`);
        expect(answer.noted, url).toEqual([]);
        expect(answer.status, url).toBeGreaterThanOrEqual(400);
      }
    }
    await rig.stop();
  });

  it('is refused when the event cannot be stored', async () => {
    const { rig, reveals } = await records(true, true);
    for (const url of routesOf(rig.investigationId)) {
      const answer = await reveals(`${url}?mask=false`);
      expect(answer.status, url).toBe(503);
      expect(answer.body, url).toContain('AUDIT_UNAVAILABLE');
    }
    await rig.stop();
  });

  it('reads a well-formed reference to an element the source no longer holds under its event, and answers it as missing', async () => {
    const { rig, reveals } = await records(true);
    const answer = await reveals('/v1/entities/demo/widget/W-404?mask=false');
    expect([answer.status, answer.noted]).toEqual([404, ['success demo']]);
    await rig.stop();
  });

  it('puts nothing on record for a reference that was tampered with', async () => {
    const { rig, reveals } = await records(true);
    for (const url of ['/v1/edges/not-a-reference?mask=false', '/v1/source-links/eyJzb3VyY2VJZCI6ImRlbW8ifQ?mask=false']) expect((await reveals(url)).noted, url).toEqual([]);
    await rig.stop();
  });
});

/** The role policy with the reveal on, which hides the types `hidden` holds at the time of the request. */
function hidingPolicy(hidden: readonly string[]): PolicyProvider {
  const policy = revealingPolicy();
  return {
    ...policy,
    decideSource: async (request) => {
      const decision = await policy.decideSource?.(request);
      return decision?.allowed === true ? { ...decision, restrictedEntityTypes: [...hidden] } : { allowed: false, reason: 'no-grant' };
    },
  };
}

const DECLARED = () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']), ruleDigestOf: () => '0123456789abcdef' });
const revealEvents = (events: readonly AuditEvent[]) => events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION).map((event) => [event.result, event.detail]);
const fields = (...names: string[]) => ({ sensitiveAccess: { fields: names } });

/** The application with an investigation open, then the types `hidden` holds hidden from the person at each read of its thread with values. */
async function opened(viewSensitive: boolean) {
  const events: AuditEvent[] = [];
  const hidden: string[] = [];
  const sink: AuditSink = { record: (event) => (events.push(event), Promise.resolve()) };
  const person = { ...LOCAL_PRINCIPAL, ...grantedOn(viewSensitive) };
  const rig = await startDeliveryRig(selectiveWriter(), {
    policy: hidingPolicy(hidden),
    principals: { resolve: () => Promise.resolve(person) },
    auditMember: sink,
    declaredTypesOf: DECLARED,
    gadgetMapping: { pii: [{ property: 'bearerName', class: 'name' }] },
  });
  events.length = 0;
  const read = (marker?: string) =>
    rig.app.inject({ method: 'GET', url: `/v1/assistant/investigations/${rig.investigationId}/thread?mask=false`, headers: marker === undefined ? {} : { [REVEAL_MARKER_HEADER]: marker } });
  return { rig, hidden, read, noted: () => revealEvents(events) };
}

async function listed(viewSensitive: boolean, hide: readonly string[]) {
  const { rig, hidden, read, noted } = await opened(viewSensitive);
  hidden.push(...hide);
  await read();
  await rig.stop();
  return noted();
}

const TWO_TYPES = parseMapping(
  fileOf(
    baseSource({
      id: 'demo',
      entities: [
        { type: 'widget', label: 'Widget', stable_id: 'widgetId', pii: [{ property: 'ownerName', class: 'name' }] },
        { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId', pii: [{ property: 'bearerName', class: 'name' }] },
      ],
      relationships: [],
    }),
  ),
  'neburyx.yaml',
);

/** A route that asks for values only once it has found what it reads, as the routes of an evidence pack do. */
async function listedLate(viewSensitive: boolean, hidden: readonly string[]) {
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: (event) => (events.push(event), Promise.resolve()) };
  const policy = hidingPolicy(hidden);
  const nothing = () => Promise.resolve(undefined);
  const recorder = createRevealRecorder({
    mapping: TWO_TYPES,
    audit: sink,
    refusals: sink,
    logger: { warn: () => undefined },
    records: { readExport: nothing, readInvestigation: nothing, readRunnablePattern: nothing, openApproval: () => undefined },
    declaredTypesOf: DECLARED,
  });
  const app = Fastify();
  app.addHook('onRequest', (request, _reply, done) => {
    replacePrincipal(request, { ...LOCAL_PRINCIPAL, ...grantedOn(viewSensitive) });
    done();
  });
  app.get('/held', async (request) => ({ values: await revealValuesOf(policy, recorder, request)('demo') }));
  await app.inject({ method: 'GET', url: '/held?mask=false' });
  await app.close();
  return revealEvents(events);
}

describe('the fields a reveal event lists', () => {
  const read = [
    ['success', true],
    ['denied', false],
  ] as const;

  it.each(read)('leave out a type hidden from the person, in the %s event', async (result, viewSensitive) => {
    expect(await listed(viewSensitive, ['gadget'])).toEqual([[result, fields('widget.ownerName')]]);
  });

  it.each(read)('leave it out too where the route asks only after it has found what it reads, in the %s event', async (result, viewSensitive) => {
    expect(await listedLate(viewSensitive, ['gadget'])).toEqual([[result, fields('widget.ownerName')]]);
  });

  it('are none when every type with such a field is hidden, and the read is still on record', async () => {
    expect(await listed(true, ['widget', 'gadget'])).toEqual([['success', fields()]]);
  });

  it('are every field the mapping marks when nothing is hidden', async () => {
    expect(await listed(true, [])).toEqual([['success', fields('gadget.bearerName', 'widget.ownerName')]]);
  });

  it('are on record again for the same turn of the switch once what is hidden has changed', async () => {
    const { rig, hidden, read: readThread, noted } = await opened(true);
    const marker = randomUUID();
    hidden.push('gadget');
    await readThread(marker);
    await readThread(marker);
    hidden.length = 0;
    await readThread(marker);
    await rig.stop();
    expect(noted()).toEqual([
      ['success', fields('widget.ownerName')],
      ['success', fields('gadget.bearerName', 'widget.ownerName')],
    ]);
  });
});
