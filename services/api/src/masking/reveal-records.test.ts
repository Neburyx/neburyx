import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import type { AuditEvent, AuditSink } from '../seams/seams.js';
import { selectiveWriter, startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { grantedOn, revealingPolicy } from '../testing/masking-policy.js';
import { SENSITIVE_ACCESS_ACTION } from './reveal.js';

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
