import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { useInstallations } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const entity = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };

describe('a picture export against the event store', () => {
  it('is answered, and its event is stored once, with the format it was asked in', async () => {
    const installation = await install('user_based');
    const person = await installation.signIn(installation.people.first);
    const opened = await installation.call(person, { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity } });
    expect(opened.statusCode, opened.body).toBe(201);
    const { id } = opened.json<{ investigation: { id: string } }>().investigation;

    const answer = await installation.call(person, { method: 'POST', url: `/v1/investigations/${id}/exports`, payload: { kind: 'view', format: 'png', entities: [entity] }, headers: { 'idempotency-key': `key-${randomUUID()}` } });

    expect(answer.statusCode, answer.body).toBe(201);
    expect(answer.json()).toMatchObject({ format: 'png', header: { source: 'demo' } });
    expect(await installation.sql(`SELECT result, detail -> 'export' ->> 'format' AS format FROM audit_events WHERE action = 'export.create'`)).toEqual([{ result: 'success', format: 'png' }]);
  });
});
