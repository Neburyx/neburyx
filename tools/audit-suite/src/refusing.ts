import { rows } from '../../../services/api/src/testing/database.js';
import type { TestDatabase } from '../../../services/api/src/testing/postgres.js';
import { asOwner } from '../../../services/api/src/testing/verify-fixtures.js';

const NO_HASH = '\\x' + '00'.repeat(32);
const LATER = 1_000_000;

/** Ends the refusal it came from. */
export type Restore = () => Promise<void>;

/** The database refuses every append: a seal that ends an hour ahead, which also stops the events written inside functions of the database. */
export async function refuseEveryAppend(database: TestDatabase): Promise<Restore> {
  await asOwner(
    database,
    `INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, sealed_at)
     VALUES ($1, now() - interval '1 minute', now() + interval '1 hour', 0, $2, $2, $2, now())`,
    [LATER, NO_HASH],
  );
  return () => asOwner(database, 'DELETE FROM audit_seals WHERE seq = $1', [LATER]);
}

/** The database refuses these events and stores every other, so the change is seen to depend on its own event and not on one written before it. */
export async function refuseEvents(database: TestDatabase, actions: readonly string[]): Promise<Restore> {
  for (const action of actions) if (!/^[a-z0-9_.-]+$/u.test(action)) throw new Error(`not an event name: ${action}`);
  await asOwner(database, `CREATE FUNCTION refuse_these() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = ANY (TG_ARGV) THEN RAISE EXCEPTION 'refused for this test'; END IF; RETURN NEW; END $$`);
  await asOwner(database, `CREATE TRIGGER refuse_these BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_these(${actions.map((action) => `'${action}'`).join(', ')})`);
  return async () => {
    await asOwner(database, 'DROP TRIGGER refuse_these ON audit_events');
    await asOwner(database, 'DROP FUNCTION refuse_these()');
  };
}

/** The stored events of these names for actions that went through: a refusal or a failure is not one. */
export async function countOfEvents(database: TestDatabase, actions: readonly string[]): Promise<number> {
  const [found] = await rows(database.ownerUrl, 'SELECT count(*)::int AS events FROM audit_events WHERE action = ANY ($1) AND result IN (\'success\', \'partial\')', [actions]);
  return Number(found?.['events']);
}
