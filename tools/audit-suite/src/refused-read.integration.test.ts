import { describe, expect, it, vi } from 'vitest';
import { rows } from '../../../services/api/src/testing/database.js';
import { useInstallations, type Installation, type Session } from '../../../services/api/src/testing/installation.js';
import { asOwner } from '../../../services/api/src/testing/verify-fixtures.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const THE_MONTH_PARTITION = `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
  WHERE i.inhparent = 'public.audit_events'::regclass AND c.relname = 'audit_events_y' || to_char(now() AT TIME ZONE 'UTC', 'YYYY"m"MM')`;
const NO_HASH = '\\x' + '00'.repeat(32);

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
    const [partition] = await rows(app.database.ownerUrl, THE_MONTH_PARTITION);
    const name = String(partition?.['name']);
    expect(name).toMatch(/^audit_events_y\d{4}m\d{2}$/u);
    await asOwner(app.database, `ALTER TABLE public.audit_events DETACH PARTITION public.${name}`);
    await asOwner(app.database, `ALTER TABLE public.${name} RENAME TO set_aside`);
    const setAside = async () => rows(app.database.ownerUrl, 'SELECT count(*)::int AS events FROM set_aside');
    const held = await setAside();
    await expectRefused(app, session);
    expect(await setAside()).toEqual(held);
    await asOwner(app.database, 'SELECT public.audit_partition_ensure(now()::date)');
    await expectRecorded(app, session);
  });
});
