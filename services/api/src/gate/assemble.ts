import { randomBytes } from 'node:crypto';
import { AppError } from '../errors.js';
import { identityHashOf } from '../registry/identity-hash.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import type { Seams } from '../seams/seams.js';
import type { Restriction } from '../mapping/narrow.js';
import { sourceViewOf, type SourceView } from './source-view.js';
import { effectiveBudgets } from '../mapping/limits.js';
import type { SavedLimitsReader } from '../mapping/limits-in-force.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import { defaultCatalog } from './default-catalog.js';
import type { ReadExecutor } from './executor.js';
import type { GateDeps } from './deps.js';
import { createGates } from './gate.js';
import type { FileQueryDeps } from './file-query.js';
import type { SchemaReadTally } from './schema-read-tally.js';
import { redactItems } from './redact/index.js';
import { createCursorCodec, type CursorCodec } from './cursor/codec.js';
import { deriveReferenceKeys, type ReferenceKeys } from '../reference/keys.js';
import type { Budgets, Clock, Gate, GateLogger, IndexReader, GateObserver, Item, SystemRunner, TemplateCatalog, GateContext } from './types.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';

export interface AssembleOptions {
  readonly mapping: MappingModel;
  readonly seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'>;
  readonly executor: ReadExecutor;
  readonly logger: GateLogger;
  readonly clock?: Clock;
  readonly observer?: GateObserver;
  readonly catalog?: TemplateCatalog;
  /** The limits saved for the sources; absent, every read is held to the mapping file alone. */
  readonly savedLimits?: SavedLimitsReader;
  readonly redact?: (items: readonly Item[], context: GateContext) => readonly Item[];
  /** Signs and checks page cursors; absent, the gate signs with a key of its own that no other process has. */
  readonly cursors?: CursorCodec;
  /** The keys of the reference tokens of keyed entity types; absent, the gate makes keys of its own, which no other process has, so a token does not outlive the process. */
  readonly referenceKeys?: ReferenceKeys;
  /** The version of the policy a cursor is bound to; Community has none. */
  /** Where file queries get their text and how it is checked again; absent, every file query is refused. */
  readonly fileQueries?: FileQueryDeps;
  /** How long a trace reuses its schema read of a source; absent, the gate's own time. 0 only in the tests that prove the reuse by its absence. */
  readonly schemaReadReuseMs?: number;
  readonly declaredTypesOf?: DeclaredTypesOf;
  /** The process's count of schema reads by trace, which outlives a gate the dev reload replaces. */
  readonly schemaReadTally?: SchemaReadTally;
}

export { defaultCatalog, defaultCatalogTemplates } from './default-catalog.js';

export function budgetsFrom(source: SourceModel): Budgets {
  return {
    timeoutMs: source.budgets.timeoutMs,
    maxPage: source.budgets.maxPage,
    requestTimeoutMs: DEFAULT_BUDGETS.requestTimeoutMs,
    countCap: source.budgets.heavyOpThreshold,
    maxHops: source.budgets.maxHops,
    pathResultsCap: source.budgets.pathResultsCap,
    userConcurrency: source.budgets.userConcurrency,
    sourceConcurrency: source.budgets.sourceConcurrency,
    queueWaitMs: source.budgets.queueWaitMs,
    breaker: { failures: source.budgets.breakerFailures, windowMs: source.budgets.breakerWindowMs, cooldownMs: source.budgets.breakerCooldownMs },
    maxValueBytes: source.budgets.maxValueBytes ?? DEFAULT_BUDGETS.maxValueBytes,
  };
}

export function assembleGate(options: AssembleOptions): { readonly gate: Gate; readonly system: SystemRunner; readonly indexes: IndexReader; readonly catalog: TemplateCatalog } {
  const catalog = options.catalog ?? defaultCatalog();
  const budgets = new Map(options.mapping.sources.map((source) => [source.id, budgetsFrom(source)]));
  // made now, so that a name the gate cannot quote stops the start
  const sources = new Map(options.mapping.sources.map((source) => [source.id, source]));
  const { savedLimits } = options;
  const budgetsInForce: GateDeps['budgetsInForce'] = savedLimits === undefined ? undefined : async (sourceId, { system, traceId }) => {
    const saved = await (system ? savedLimits.held(sourceId) : savedLimits.of(sourceId, traceId));
    const source = sources.get(sourceId);
    if (saved === undefined || source === undefined) return undefined;
    if (saved === 'unavailable') return system ? undefined : saved;
    const inForce = effectiveBudgets(source, saved.get(sourceId));
    // the count bound stays the file's: a saved threshold only warns and asks first
    return budgetsFrom({ ...source, budgets: { ...inForce, heavyOpThreshold: source.budgets.heavyOpThreshold } });
  };
  for (const source of sources.values()) sourceViewOf(source, undefined);
  const viewOf = (sourceId: string, restriction: Restriction | undefined): SourceView => {
    const found = sources.get(sourceId);
    if (found === undefined) throw new AppError('NOT_FOUND');
    return sourceViewOf(found, restriction);
  };
  const identities = new Map(options.mapping.sources.map((source) => [source.id, identityHashOf(source)]));
  const gates = createGates({
    seams: options.seams,
    catalog,
    executor: options.executor,
    budgetsFor: (sourceId) => {
      const found = budgets.get(sourceId);
      if (found === undefined) throw new AppError('NOT_FOUND');
      return found;
    },
    ...(budgetsInForce === undefined ? {} : { budgetsInForce }),
    cursors: options.cursors ?? createCursorCodec({ key: randomBytes(32), clock: options.clock ?? Date.now }),
    references: options.referenceKeys ?? deriveReferenceKeys(randomBytes(32)),
    sourceIdentityHash: (sourceId) => {
      const found = identities.get(sourceId);
      if (found === undefined) throw new AppError('NOT_FOUND');
      return found;
    },
    modelFor: (sourceId, restriction) => viewOf(sourceId, restriction).model,
    allowlistFor: (sourceId, restriction) => viewOf(sourceId, restriction).allowlist,
    redact: options.redact ?? redactItems,
    clock: options.clock ?? Date.now,
    logger: options.logger,
    observer: options.observer,
    fileQueries: options.fileQueries,
    schemaReadReuseMs: options.schemaReadReuseMs,
    declaredTypesOf: options.declaredTypesOf,
    schemaReadTally: options.schemaReadTally,
  });
  return { ...gates, catalog };
}
