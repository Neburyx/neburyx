import { rows, testPool } from '../../../services/api/src/testing/database.js';
import type { TestDatabase } from '../../../services/api/src/testing/postgres.js';
import { asOwner } from '../../../services/api/src/testing/verify-fixtures.js';

const NO_HASH = '\\x' + '00'.repeat(32);
const LATER = 1_000_000;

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

const HELD = 7_301_944;

export interface Held {
  /** Whether a writer came to store one of the rows held, one that has given up since included. */
  readonly reached: () => Promise<boolean>;
  readonly release: () => Promise<void>;
}

/**
 * The database keeps a writer of one of these rows, each an action and a result, waiting until the release, and stores every other row as before.
 * The writer asks again and again instead of waiting for the lock: an append gives up a lock wait long before an answer could be looked for.
 */
export async function holdRows(database: TestDatabase, held: readonly string[]): Promise<Held> {
  for (const row of held) if (!/^[a-z0-9_.-]+ [a-z]+$/u.test(row)) throw new Error(`not an action and a result: ${row}`);
  const pool = testPool(database.ownerUrl);
  const drop = async () => {
    await asOwner(database, 'DROP TRIGGER IF EXISTS hold_these ON audit_events');
    await asOwner(database, 'DROP FUNCTION IF EXISTS hold_these()');
    await asOwner(database, 'DROP SEQUENCE IF EXISTS hold_reached');
  };
  try {
    const keeper = await pool.connect();
    try {
      await keeper.query('SELECT pg_advisory_lock($1)', [HELD]);
      // a step of a sequence stays when the writer gives up and its transaction is rolled back, and the function takes it as the owner of the sequence
      await asOwner(database, 'CREATE SEQUENCE hold_reached');
      await asOwner(database, `CREATE FUNCTION hold_these() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$ BEGIN IF NEW.action || ' ' || NEW.result = ANY (TG_ARGV) THEN PERFORM nextval('hold_reached'); WHILE NOT pg_try_advisory_xact_lock_shared(${HELD}) LOOP PERFORM pg_sleep(0.02); END LOOP; END IF; RETURN NEW; END $$`);
      await asOwner(database, `CREATE TRIGGER hold_these BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION hold_these(${held.map((row) => `'${row}'`).join(', ')})`);
    } catch (error) {
      keeper.release(true);
      await drop();
      throw error;
    }
    return {
      reached: async () => {
        const [found] = await rows(database.ownerUrl, 'SELECT is_called AS reached FROM public.hold_reached');
        return found?.['reached'] === true;
      },
      release: async () => {
        try {
          // ending the connection that holds the lock lets every waiting writer go on
          keeper.release(true);
          await drop();
        } finally {
          await pool.end();
        }
      },
    };
  } catch (error) {
    await pool.end();
    throw error;
  }
}

/** The stored events of these names for actions that went through: a refusal or a failure is not one. */
export async function countOfEvents(database: TestDatabase, actions: readonly string[]): Promise<number> {
  const [found] = await rows(database.ownerUrl, 'SELECT count(*)::int AS events FROM audit_events WHERE action = ANY ($1) AND result IN (\'success\', \'partial\')', [actions]);
  return Number(found?.['events']);
}
