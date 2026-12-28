import { commitTransaction, TransactionNotCommittedError, type AuditTransaction } from '@neburyx/contracts';
import type pg from 'pg';
import { z } from 'zod';
import { errorCode } from '../database-errors.js';
import { UnreadSourceRules } from '../errors.js';
import { RULE_ROLES, type EffectiveRules } from '../mapping/type-rules.js';
import { replacementOfUnread, ruleChangesOf, type RuleChange } from '../type-rules/changes.js';

const names = z.array(z.string());
const sourceRules = z.partialRecord(z.enum(RULE_ROLES), z.strictObject({ entities: names, labels: names, relationships: names }));

/** The most sources one query of the record asks for. */
const SOURCES_PER_READ = 100;
const RULES_OF_SOURCES = 'SELECT source_id, rules FROM public.recorded_type_rules WHERE source_id = ANY($1::text[])';

// only the sources a caller names are read: the table keeps the row of a source that has since left the file
async function rowsOf(db: pg.Pool | pg.PoolClient, sourceIds: readonly string[]): Promise<readonly { source_id: string; rules: unknown }[]> {
  const rows: { source_id: string; rules: unknown }[] = [];
  for (let from = 0; from < sourceIds.length; from += SOURCES_PER_READ) {
    rows.push(...(await db.query<{ source_id: string; rules: unknown }>(RULES_OF_SOURCES, [sourceIds.slice(from, from + SOURCES_PER_READ)])).rows);
  }
  return rows;
}

/** The rules last recorded for each of `sourceIds`; a source with no row has none. A row of another shape fails the read: it is never taken for no rules. */
export async function readRecordedTypeRules(db: pg.Pool | pg.PoolClient, sourceIds: readonly string[]): Promise<EffectiveRules> {
  return Object.fromEntries((await rowsOf(db, sourceIds)).map((row) => [row.source_id, sourceRules.parse(row.rules)]));
}

export interface RecordOfSources {
  readonly rules: EffectiveRules;
  /** The sources whose row is of another shape: nothing is known of their rules. */
  readonly unreadable: ReadonlySet<string>;
}

/** As `readRecordedTypeRules`, for work over several sources: a row of another shape names its own source and fails no other. */
async function readRecordOfSources(db: pg.Pool | pg.PoolClient, sourceIds: readonly string[]): Promise<RecordOfSources> {
  const read = (await rowsOf(db, sourceIds)).map((row) => ({ sourceId: row.source_id, parsed: sourceRules.safeParse(row.rules) }));
  return {
    rules: Object.fromEntries(read.flatMap(({ sourceId, parsed }) => (parsed.success ? [[sourceId, parsed.data]] : []))),
    unreadable: new Set(read.flatMap(({ sourceId, parsed }) => (parsed.success ? [] : [sourceId]))),
  };
}

const UNDEFINED_TABLE = '42P01';
/** Asked of the catalog, which every login reads whatever its rights and its search path: a table that is there and out of this login's reach is not taken for none. */
const RECORD_TABLE = `SELECT 1 FROM pg_catalog.pg_class AS tables JOIN pg_catalog.pg_namespace AS schemas ON schemas.oid = tables.relnamespace WHERE schemas.nspname = 'public' AND tables.relname = 'recorded_type_rules'`;

/** `undefined` where the database has no table of the record yet. Every other failure is thrown: a recorded rule may exist that cannot be read. */
async function ifMade<T>(db: pg.Pool, read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (errorCode(error) !== UNDEFINED_TABLE || (await db.query(RECORD_TABLE)).rows.length > 0) throw error;
    return undefined;
  }
}

export const readRecordedTypeRulesIfMade = (db: pg.Pool, sourceIds: readonly string[]): Promise<EffectiveRules | undefined> => ifMade(db, () => readRecordedTypeRules(db, sourceIds));

export const readRecordOfSourcesIfMade = (db: pg.Pool, sourceIds: readonly string[]): Promise<RecordOfSources | undefined> => ifMade(db, () => readRecordOfSources(db, sourceIds));

/** What a write is held to. Called with the record of `sourceIds` as read inside the write's transaction, it throws where the process may not make the write; it is given `undefined` where the database has no table of the record. */
export interface RecordCondition {
  (recorded: EffectiveRules | undefined): void;
  readonly sourceIds: readonly string[];
}

/**
 * Asks `condition` of the record inside a write's transaction and keeps the record as it was asked until that transaction ends: a record that is being made is waited for, and one that comes
 * later waits. It is called before the transaction locks anything else, so neither side can wait for the other in a circle.
 */
export async function holdRecord(client: pg.PoolClient, condition: RecordCondition | undefined): Promise<void> {
  if (condition === undefined) return;
  if ((await client.query(RECORD_TABLE)).rows.length === 0) {
    condition(undefined);
    return;
  }
  // the weakest lock that the one of a record conflicts with: writes of this kind do not hold each other up
  await client.query('LOCK TABLE public.recorded_type_rules IN ROW SHARE MODE');
  const { rules, unreadable } = await readRecordOfSources(client, condition.sourceIds);
  // a write under rules nothing is known of is refused as the rules refuse, never counted as a write that failed
  if (unreadable.size > 0) throw new UnreadSourceRules();
  condition(rules);
}

/** Called inside the transaction of a record that changes something; when it rejects, nothing is recorded. */
export type BeforeRecordCommit = (changes: readonly RuleChange[], transaction: AuditTransaction) => Promise<void>;

/** The COMMIT was sent and its answer never came: the change and what was written with it may both be stored, or neither. */
export class RecordOutcomeUnknownError extends Error {}

/**
 * Records the rules the file has for each of `sourceIds`, one row a source and none where it hides nothing, and leaves every other source's row. In one transaction, one run at a time, it compares with
 * what is recorded, writes the sources that differ and those whose row cannot be read, and what `beforeCommit` writes, and answers with those changes; it writes nothing when there is none.
 */
export async function recordTypeRules(db: pg.Pool, file: EffectiveRules, sourceIds: readonly string[], beforeCommit: BeforeRecordCommit): Promise<readonly RuleChange[]> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // the table and not its rows: a first run has no row to lock. Plain reads are not held up.
    await client.query('LOCK TABLE public.recorded_type_rules IN EXCLUSIVE MODE');
    const { rules, unreadable } = await readRecordOfSources(client, sourceIds);
    const changes = sourceIds.flatMap((sourceId) => (unreadable.has(sourceId) ? [replacementOfUnread(file, sourceId)] : ruleChangesOf(rules, file, [sourceId])));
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
