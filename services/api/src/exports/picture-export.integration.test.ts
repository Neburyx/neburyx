import { randomUUID } from 'node:crypto';
import { errorResponseSchema } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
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

  it('that is refused is refused again under its key, and each time the refusal is stored as the first one was', async () => {
    const installation = await install('user_based');
    const person = await installation.signIn(installation.people.first);
    const opened = await installation.call(person, { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity } });
    const { id } = opened.json<{ investigation: { id: string } }>().investigation;
    await installation.sql(`DELETE FROM source_grants WHERE user_id = $1 AND source_id = 'demo'`, [person.userId]);
    const request = { method: 'POST' as const, url: `/v1/investigations/${id}/exports`, payload: { kind: 'view', format: 'png', entities: [entity] }, headers: { 'idempotency-key': `key-${randomUUID()}` } };
    const answered = async () => {
      const answer = await installation.call(person, request);
      return { status: answer.statusCode, code: errorResponseSchema.parse(answer.json()).error.code };
    };
    const denials = () => installation.sql(`SELECT action, result, source_id, resource_type, resource_ref, detail FROM audit_events WHERE actor_id = $1 AND result = 'denied'`, [person.userId]);

    const first = await answered();
    const again = await answered();

    expect(first).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(again).toEqual(first);
    // the events of a refusal are queued
    await vi.waitFor(async () => expect(await denials()).toHaveLength(2), { timeout: 10_000 });
    const [one, two] = await denials();
    expect(two).toEqual(one);
  });
});
