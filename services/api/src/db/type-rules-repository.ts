import { commitTransaction, TransactionNotCommittedError, type AuditTransaction } from '@neburyx/contracts';
import type pg from 'pg';
import { z } from 'zod';
import { errorCode } from '../database-errors.js';
import { RULE_ROLES, type EffectiveRules } from '../mapping/type-rules.js';
import { ruleChangesOf, type RuleChange } from '../type-rules/changes.js';

const names = z.array(z.string());
const sourceRules = z.partialRecord(z.enum(RULE_ROLES), z.strictObject({ entities: names, labels: names, relationships: names }));

const EVERY_RULE = 'SELECT source_id, rules FROM public.recorded_type_rules';
const RULE_OF_SOURCE = `${EVERY_RULE} WHERE source_id = $1`;

/** The rules last recorded, by source, of one source where it is named; a source with no row has none. A row of another shape fails the read: it is never taken for no rules. */
export async function readRecordedTypeRules(db: pg.Pool | pg.PoolClient, sourceId?: string): Promise<EffectiveRules> {
  const result = await db.query<{ source_id: string; rules: unknown }>(sourceId === undefined ? EVERY_RULE : RULE_OF_SOURCE, sourceId === undefined ? [] : [sourceId]);
  return Object.fromEntries(result.rows.map((row) => [row.source_id, sourceRules.parse(row.rules)]));
}

const UNDEFINED_TABLE = '42P01';
/** Asked of the catalog, which every login reads whatever its rights and its search path: a table that is there and out of this login's reach is not taken for none. */
const RECORD_TABLE = `SELECT 1 FROM pg_catalog.pg_class AS tables JOIN pg_catalog.pg_namespace AS schemas ON schemas.oid = tables.relnamespace WHERE schemas.nspname = 'public' AND tables.relname = 'recorded_type_rules'`;

/** As `readRecordedTypeRules`, and `undefined` where the database has no table of the record yet. Every other failure is thrown: a recorded rule may exist that cannot be read. */
export async function readRecordedTypeRulesIfMade(db: pg.Pool, sourceId?: string): Promise<EffectiveRules | undefined> {
  try {
    return await readRecordedTypeRules(db, sourceId);
  } catch (error) {
    if (errorCode(error) !== UNDEFINED_TABLE || (await db.query(RECORD_TABLE)).rows.length > 0) throw error;
    return undefined;
  }
}

/** Throws where the record, read inside the transaction of a write, does not let the process make that write; it is given `undefined` where the database has no table of the record. */
export type RecordCondition = (recorded: EffectiveRules | undefined) => void;

/**
 * Asks `condition` of the record inside a write's transaction and keeps the record as it was asked until that transaction ends: a record that is being made is waited for, and one that comes
 * later waits. It is called before the transaction locks anything else, so neither side can wait for the other in a circle.
 */
export async function holdRecord(client: pg.PoolClient, condition: RecordCondition | undefined, sourceId?: string): Promise<void> {
  if (condition === undefined) return;
  if ((await client.query(RECORD_TABLE)).rows.length === 0) {
    condition(undefined);
    return;
  }
  // the weakest lock that the one of a record conflicts with: writes of this kind do not hold each other up
  await client.query('LOCK TABLE public.recorded_type_rules IN ROW SHARE MODE');
  condition(await readRecordedTypeRules(client, sourceId));
}

/** Called inside the transaction of a record that changes something; when it rejects, nothing is recorded. */
export type BeforeRecordCommit = (changes: readonly RuleChange[], transaction: AuditTransaction) => Promise<void>;

/** The COMMIT was sent and its answer never came: the change and what was written with it may both be stored, or neither. */
export class RecordOutcomeUnknownError extends Error {}

/**
 * Records the rules the file has for each of `sourceIds`, one row a source and none where it hides nothing, and leaves every other source's row. In one transaction, one run at a time, it compares with
 * what is recorded, writes the sources that differ and what `beforeCommit` writes, and answers with those changes; it writes nothing when none differs.
 */
export async function recordTypeRules(db: pg.Pool, file: EffectiveRules, sourceIds: readonly string[], beforeCommit: BeforeRecordCommit): Promise<readonly RuleChange[]> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // the table and not its rows: a first run has no row to lock. Plain reads are not held up.
    await client.query('LOCK TABLE public.recorded_type_rules IN EXCLUSIVE MODE');
    const changes = ruleChangesOf(await readRecordedTypeRules(client), file, sourceIds);
    for (const { sourceId, after } of changes) {
      if (after === undefined) await client.query('DELETE FROM public.recorded_type_rules WHERE source_id = $1', [sourceId]);
      else await client.query('INSERT INTO public.recorded_type_rules (source_id, rules) VALUES ($1, $2::jsonb) ON CONFLICT (source_id) DO UPDATE SET rules = excluded.rules', [sourceId, JSON.stringify(after)]);
    }
    if (changes.length > 0) await beforeCommit(changes, client);
    try {
      await commitTransaction(client);
    } catch (error) {
      if (changes.length === 0 || error instanceof TransactionNotCommittedError) throw error;
      throw new RecordOutcomeUnknownError();
    }
    return changes;
  } catch (error) {
    // A failed rollback must not hide the error that caused it; the connection is released either way.
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
