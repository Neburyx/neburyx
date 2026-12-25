import type { AuditSinkContext, AuditTransaction } from '@neburyx/contracts';
import type pg from 'pg';
import { STORE_QUERY_TIMEOUT_MS, STORE_STATEMENT_TIMEOUT_MS } from '../app-store.js';
import { createAuditStore, type AuditStore } from '../audit/store-sink.js';
import { databaseMessage, errorCode } from '../database-errors.js';
import { ensureAuditPartition } from '../db/audit-partitions-repository.js';
import { createPool } from '../db/pool.js';
import { RecordOutcomeUnknownError, recordTypeRules, type BeforeRecordCommit } from '../db/type-rules-repository.js';
import { uuidv7 } from '../identity/uuid.js';
import { monthsToKeep } from '../jobs/audit-partitions.js';
import type { MappingModel } from '../mapping/model.js';
import { effectiveRulesOf, RULE_ROLES, type EffectiveRule, type EffectiveRules } from '../mapping/type-rules.js';
import type { RuleChange } from './changes.js';
import type { TypeRulesIo } from './command.js';

const FAILURE = 1;
const RECORD_AUDIT_ACTION = 'source.type_rules.record';
/** The events are written through the record's own transaction: the pool of the writer is not used for them. */
const AUDIT_POOL_SIZE = 1;
const AUDIT_TIMEOUT_MS = 5000;
/** A cancelled statement and a lock not given. */
const TOOK_TOO_LONG = new Set(['57014', '55P03']);
const UNDEFINED_FUNCTION = '42883';

class EventNotStored extends Error {}

export interface TypeRulesRecorder {
  recordRules(file: EffectiveRules, sourceIds: readonly string[], beforeCommit: BeforeRecordCommit): Promise<readonly RuleChange[]>;
  close(): Promise<void>;
}

/** Two first runs can both find the month without a partition, and one of them then fails to make it: the second try finds it made. */
export async function makePartitionOfThisMonth(pool: pg.Pool): Promise<void> {
  for (const month of monthsToKeep(new Date(), 0)) await ensureAuditPartition(pool, month).catch(() => ensureAuditPartition(pool, month));
}

/** Not the opener of the other commands: that one refuses a database no API has started on, and rules are recorded before the first start. */
function openRecorder(url: string): TypeRulesRecorder {
  const pool = createPool(url, () => undefined, { max: 1, statementTimeoutMs: STORE_STATEMENT_TIMEOUT_MS, queryTimeoutMs: STORE_QUERY_TIMEOUT_MS });
  return {
    async recordRules(file, sourceIds, beforeCommit) {
      // the trail takes no event for a month without a partition, and nothing else may have run for months to make this one
      await makePartitionOfThisMonth(pool);
      return recordTypeRules(pool, file, sourceIds, beforeCommit);
    },
    close: () => pool.end(),
  };
}

/** One event for each changed source: the source, the roles and the type names, and nothing else. */
async function storeEvents(audit: AuditStore, changes: readonly RuleChange[], transaction: AuditTransaction): Promise<void> {
  const traceId = `tr-cli-${Date.now()}`;
  const names = (rule: EffectiveRule) => ({ entities: [...rule.entities], relationships: [...rule.relationships] });
  for (const { sourceId, roles } of changes) {
    const typeRules = Object.fromEntries(roles.map(({ role, hidden, shown }) => [role, { hidden: names(hidden), shown: names(shown) }]));
    try {
      await audit.sink.record({ actorId: 'system', actorRole: 'system', action: RECORD_AUDIT_ACTION, result: 'success', sourceId, traceId, detail: { typeRules } }, { transaction });
    } catch {
      throw new EventNotStored();
    }
  }
}

/** What the run says of a failure. The sentences name nothing of the connection: no address, login or database name. */
function failureOf(error: unknown): string {
  if (error instanceof RecordOutcomeUnknownError) return 'whether the rules were recorded is not known: run neburyx type-rules to compare\n';
  return `nothing was recorded: ${causeOfFailure(error)}`;
}

function causeOfFailure(error: unknown): string {
  if (error instanceof EventNotStored) return 'the event of the change could not be stored\n';
  const code = errorCode(error) ?? '';
  // asked first: 57014 is of a class that otherwise reads as a server that cannot be reached
  if (TOOK_TOO_LONG.has(code)) return 'the database took too long to answer; another run may be recording\n';
  // the function that makes the audit partition is met before any table, and is missing where the schema is behind
  if (code === UNDEFINED_FUNCTION) return 'the database schema is behind this version; run neburyx migrate\n';
  return databaseMessage(error) ?? 'the rules could not be recorded\n';
}

function listed(rule: EffectiveRule): string {
  const parts = [
    ['entity types', rule.entities],
    ['labels', rule.labels],
    ['relationship types', rule.relationships],
  ] as const;
  const held = parts.flatMap(([title, names]) => (names.length === 0 ? [] : [`${title} ${names.join(', ')}`]));
  return held.length === 0 ? 'nothing' : held.join('; ');
}

function report(sourceIds: readonly string[], changes: readonly RuleChange[]): string {
  if (changes.length === 0) return 'nothing changes: the file is what is recorded\n';
  const lines = sourceIds.flatMap((sourceId) => {
    const change = changes.find((each) => each.sourceId === sourceId);
    return [
      `source ${sourceId}`,
      ...RULE_ROLES.flatMap((role) => {
        const found = change?.roles.find((each) => each.role === role);
        return found === undefined ? [`  ${role}: no change`] : [`  ${role}:`, `    newly hidden: ${listed(found.hidden)}`, `    newly shown: ${listed(found.shown)}`];
      }),
    ];
  });
  return `${lines.join('\n')}\nrecorded: restart every process with this file\n`;
}

/**
 * `neburyx type-rules record`: records what the file hides on each of its sources and writes one audit event for each source that changes, in the transaction of the change, so a change that cannot be
 * recorded in the trail is not made. It reads no source. Exit 0 when done (also when nothing changed), 1 for a failure.
 */
export async function recordRules(mapping: MappingModel, databaseUrl: string, io: TypeRulesIo): Promise<number> {
  const sourceIds = mapping.sources.map((source) => source.id);
  let recorder: TypeRulesRecorder | undefined;
  let audit: AuditStore | undefined;
  try {
    recorder = (io.openRecorder ?? openRecorder)(databaseUrl);
    const context: AuditSinkContext = { databaseUrl, poolSize: AUDIT_POOL_SIZE, connectionTimeoutMs: AUDIT_TIMEOUT_MS, statementTimeoutMs: AUDIT_TIMEOUT_MS, queryTimeoutMs: AUDIT_TIMEOUT_MS, newId: uuidv7, onConnectionError: () => undefined };
    const store = (audit = (io.openAuditStore ?? createAuditStore)(context));
    const changes = await recorder.recordRules(effectiveRulesOf(mapping), sourceIds, (found, transaction) => storeEvents(store, found, transaction));
    io.stdout.write(report(sourceIds, changes));
    return 0;
  } catch (error) {
    io.stderr.write(failureOf(error));
    return FAILURE;
  } finally {
    await audit?.close();
    await recorder?.close();
  }
}
