import { rmSync } from 'node:fs';
import { REVEAL_MARKER_HEADER } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import type { AuditEvent, AuditSink } from '../seams/seams.js';
import { DONE, ROUTE_TO_W1 } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { grantedOn, revealingPolicy } from '../testing/masking-policy.js';
import { documentedOperations, NO_VALUE } from '../testing/masking-sweep.js';
import { MASKED_ROUTES } from './floor.js';
import { SENSITIVE_ACCESS_ACTION } from './reveal.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

/**
 * What a route that takes no `mask` does with the values of a source for a person who may reveal on it. None of them permits a reveal, so each `stays masked`:
 * it answers as to a person who may not. A route that takes `mask` reveals, unless its source is not looked up, and then it stays masked too.
 */
const WITHOUT_MASK: Readonly<Record<string, 'stays masked'>> = {
  'GET /v1/assistant/threads': 'stays masked',
  'GET /v1/investigations': 'stays masked',
  'GET /v1/investigations/:id': 'stays masked',
  'GET /v1/investigations/:id/oversight': 'stays masked',
  'GET /v1/investigations/:id/views': 'stays masked',
  'GET /v1/views': 'stays masked',
  'GET /v1/exports/:id': 'stays masked',
  'GET /v1/patterns': 'stays masked',
  'POST /v1/patterns': 'stays masked',
  'PUT /v1/patterns/:id': 'stays masked',
  'GET /v1/templates': 'stays masked',
};

const nothing = Object.values(NO_VALUE).flat();

describe('the delivery inventory of the reveal', () => {
  it('says of every operation that returns a value of a source whether it reveals or stays masked, and names none that is gone', () => {
    const listed = [...nothing, ...Object.keys(MASKED_ROUTES), ...Object.keys(WITHOUT_MASK)];
    expect([...listed].sort()).toEqual([...documentedOperations()].sort());
  });

  it('gives no value on a route that stays masked, to a person who may reveal and has just revealed', async () => {
    const value = 'Zed Marker';
    const person = { ...LOCAL_PRINCIPAL, ...grantedOn(true) };
    // an open under oversight is an Administrator's, of another person's investigation
    const overseer = { ...person, id: '0198c0de-0000-7000-8000-00000000000a', role: 'administrator' as const };
    let asking: typeof person | typeof overseer = person;
    const events: AuditEvent[] = [];
    const sink: AuditSink = { record: (event) => Promise.resolve(void events.push(event)) };
    const rig = await startDeliveryRig({ sink }, { policy: revealingPolicy(), principals: { resolve: () => Promise.resolve(asking), current: () => Promise.resolve(asking), again: () => Promise.resolve(asking) }, auditMember: sink, name: (id) => `${value} ${id}` });
    // values are first kept: in a turn of the assistant and in an export
    rig.stub.script(ROUTE_TO_W1, DONE, '{"sentences":[{"text":"Widget W-1 is listed.","cites":["r1"]}]}');
    expect((await rig.turn('Which accounts are shown?', { mask: false })).statusCode).toBe(200);
    await rig.threadWritten(1);
    const made = await rig.post(`/v1/investigations/${rig.investigationId}/exports`, { kind: 'view', format: 'json', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], mask: false }, { 'idempotency-key': 'inventory-key-0000000000000001' });
    expect(made.statusCode, made.body).toBe(201);
    const ids: Record<string, string> = { '/v1/investigations/:id': rig.investigationId, '/v1/exports/:id': (made.json() as { readonly id: string }).id };
    events.length = 0;
    for (const route of Object.keys(WITHOUT_MASK).filter((each) => each.startsWith('GET '))) {
      const template = route.slice('GET '.length);
      const [base] = Object.keys(ids).filter((each) => template.startsWith(each));
      const url = `${template.replace(':id', base === undefined ? '' : (ids[base] ?? ''))}${['/v1/templates', '/v1/patterns'].includes(template) ? '?sourceId=demo' : ''}`;
      asking = template.endsWith('/oversight') ? overseer : person;
      const answer = await rig.app.inject({ method: 'GET', url, headers: { [REVEAL_MARKER_HEADER]: '6f1c3a52-9d2e-4a58-9a57-0f4a1c2b3d4e' } });
      // the record of a file made with values is refused wherever its download without mask=false is
      expect(answer.statusCode, `${url} ${answer.body}`).toBe(template === '/v1/exports/:id' ? 403 : 200);
      expect(answer.body, url).not.toContain(value);
    }
    expect(events.filter((event) => event.action === SENSITIVE_ACCESS_ACTION)).toEqual([]);
    await rig.stop();
  });
});
