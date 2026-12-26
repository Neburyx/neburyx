import { openInvestigationResponseSchema } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { rows } from '../../../services/api/src/testing/database.js';
import { useInstallations, type Installation, type Session } from '../../../services/api/src/testing/installation.js';
import { asOwner } from '../../../services/api/src/testing/verify-fixtures.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const THE_MONTH_PARTITION = `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
  WHERE i.inhparent = 'public.audit_events'::regclass AND c.relname = 'audit_events_y' || to_char(now() AT TIME ZONE 'UTC', 'YYYY"m"MM')`;
const NO_HASH = '\\x' + '00'.repeat(32);
const NO_INVESTIGATION = '00000000-0000-7000-8000-000000000000';

async function signedIn() {
  const app = await install('user_based');
  return { app, session: await app.signIn(app.people.first) };
}
const readEntity = (app: Installation, session: Session) => app.call(session, { method: 'GET', url: '/v1/entities/demo/widget/W-1' });
const actions = async (app: Installation): Promise<readonly string[]> => (await rows(app.database.ownerUrl, 'SELECT action FROM audit_events ORDER BY at, id')).map((row) => String(row['action']));

async function expectRefused(app: Installation, session: Session): Promise<void> {
  const before = await actions(app);
  const refused = await readEntity(app, session);
  expect(refused.statusCode, refused.body).toBe(503);
  expect(refused.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
  expect(refused.body).not.toMatch(/W-1|widget/iu);
  expect(await actions(app)).toEqual(before);
}

/** Takes the month's partition away, so the database refuses every event; gives how to see what was set aside and how to put a partition back. */
async function withoutPartition(app: Installation) {
  const [partition] = await rows(app.database.ownerUrl, THE_MONTH_PARTITION);
  const name = String(partition?.['name']);
  expect(name).toMatch(/^audit_events_y\d{4}m\d{2}$/u);
  await asOwner(app.database, `ALTER TABLE public.audit_events DETACH PARTITION public.${name}`);
  await asOwner(app.database, `ALTER TABLE public.${name} RENAME TO set_aside`);
  return {
    setAside: () => rows(app.database.ownerUrl, 'SELECT count(*)::int AS events FROM set_aside'),
    restore: () => asOwner(app.database, 'SELECT public.audit_partition_ensure(now()::date)'),
  };
}

/** The read answers, and what it added to the trail is the index read's event and the read's own. */
async function expectRecorded(app: Installation, session: Session): Promise<void> {
  const before = (await actions(app)).length;
  const answered = await readEntity(app, session);
  expect(answered.statusCode, answered.body).toBe(200);
  expect(answered.body).toContain('W-1');
  expect((await actions(app)).slice(before)).toEqual(['source.schema_indexes', 'entity.load']);
}

describe('a read whose event the database refuses', () => {
  it('releases nothing while a seal ends after the database clock, and answers once it has passed', async () => {
    const { app, session } = await signedIn();
    const { ownerUrl } = app.database;
    await asOwner(
      app.database,
      `INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, sealed_at)
       VALUES (1, now() - interval '1 minute', now() + interval '4 seconds', 0, $1, $1, $1, now())`,
      [NO_HASH],
    );
    await expectRefused(app, session);
    await vi.waitFor(async () => expect(await rows(ownerUrl, 'SELECT now() > window_end AS past FROM audit_seals')).toEqual([{ past: true }]), { timeout: 10_000, interval: 200 });
    await expectRecorded(app, session);
  });

  it('releases nothing while the month has no partition, and answers once it has one again', async () => {
    const { app, session } = await signedIn();
    const { setAside, restore } = await withoutPartition(app);
    const held = await setAside();
    await expectRefused(app, session);
    expect(await setAside()).toEqual(held);
    await restore();
    await expectRecorded(app, session);
  });

  it('lists and opens nothing of another person’s investigation for an Administrator, and answers once it can be recorded', async () => {
    const app = await install('user_based');
    const owner = await app.signIn(app.people.first);
    const opened = await app.call(owner, { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', caseRef: 'CASE-OVERSIGHT', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } } });
    expect(opened.statusCode, opened.body).toBe(201);
    const { id } = openInvestigationResponseSchema.parse(opened.json()).investigation;
    const administrator = await app.signIn(app.people.second);
    await app.sql(`UPDATE users SET role = 'administrator' WHERE id = $1`, [administrator.userId]);
    const reads = [
      { url: '/v1/investigations?oversight=true', action: 'investigation.list.oversight', answers: 200 },
      { url: `/v1/investigations/${id}/oversight`, action: 'investigation.open.oversight', answers: 200 },
      // a refused open is recorded before it is answered, so it is not answered either
      { url: `/v1/investigations/${NO_INVESTIGATION}/oversight`, action: 'investigation.open.oversight', answers: 404 },
    ];
    const { setAside, restore } = await withoutPartition(app);
    const held = await setAside();
    for (const { url } of reads) {
      const refused = await app.call(administrator, { method: 'GET', url });
      expect(refused.statusCode, `${url}: ${refused.body}`).toBe(503);
      expect(refused.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
      expect(refused.body).not.toMatch(/W-1|widget|CASE-OVERSIGHT/iu);
    }
    expect(await setAside()).toEqual(held);
    await restore();
    for (const { url, action, answers } of reads) {
      const before = (await actions(app)).length;
      const answered = await app.call(administrator, { method: 'GET', url });
      expect(answered.statusCode, `${url}: ${answered.body}`).toBe(answers);
      expect((await actions(app)).slice(before), url).toContain(action);
    }
  });
});
