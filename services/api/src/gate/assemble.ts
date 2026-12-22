import { randomBytes } from 'node:crypto';
import { AppError } from '../errors.js';
import { identityHashOf } from '../registry/identity-hash.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import type { Seams } from '../seams/seams.js';
import { allowlistFromMapping } from './allowlist.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import { defaultCatalog } from './default-catalog.js';
import type { ReadExecutor } from './executor.js';
import { createGates } from './gate.js';
import type { FileQueryDeps } from './file-query.js';
import type { SchemaReadTally } from './schema-read-tally.js';
import { redactItems } from './redact/index.js';
import { createCursorCodec, type CursorCodec } from './cursor/codec.js';
import { deriveReferenceKeys, type ReferenceKeys } from '../reference/keys.js';
import { normalizeModelOf } from './normalize/model.js';
import type { Budgets, Clock, Gate, GateLogger, IndexReader, GateObserver, Item, SourceAllowlist, SystemRunner, TemplateCatalog, GateContext } from './types.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';

export interface AssembleOptions {
  readonly mapping: MappingModel;
  readonly seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'>;
  readonly executor: ReadExecutor;
  readonly logger: GateLogger;
  readonly clock?: Clock;
  readonly observer?: GateObserver;
  readonly catalog?: TemplateCatalog;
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
  const allowlists = new Map<string, SourceAllowlist>(options.mapping.sources.map((source) => [source.id, allowlistFromMapping(source)]));
  const identities = new Map(options.mapping.sources.map((source) => [source.id, identityHashOf(source)]));
  const models = new Map(options.mapping.sources.map((source) => [source.id, normalizeModelOf(source)]));
  const gates = createGates({
    seams: options.seams,
    catalog,
    executor: options.executor,
    budgetsFor: (sourceId) => {
      const found = budgets.get(sourceId);
      if (found === undefined) throw new AppError('NOT_FOUND');
      return found;
    },
    cursors: options.cursors ?? createCursorCodec({ key: randomBytes(32), clock: options.clock ?? Date.now }),
    references: options.referenceKeys ?? deriveReferenceKeys(randomBytes(32)),
    sourceIdentityHash: (sourceId) => {
      const found = identities.get(sourceId);
      if (found === undefined) throw new AppError('NOT_FOUND');
      return found;
    },
    modelFor: (sourceId) => {
      const found = models.get(sourceId);
      if (found === undefined) throw new AppError('NOT_FOUND');
      return found;
    },
    allowlistFor: (sourceId) => {
      const found = allowlists.get(sourceId);
      if (found === undefined) throw new AppError('NOT_FOUND');
      return found;
    },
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
