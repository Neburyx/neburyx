import type { SavedLimitsReader } from '../mapping/limits-in-force.js';
import type { MappingModel } from '../mapping/model.js';
import type { Seams } from '../seams/seams.js';
import type { ReferenceKeys } from '../reference/keys.js';
import { createNeo4jExecutor } from '../sources/executor.js';
import { assembleGate } from './assemble.js';
import type { CursorCodec } from './cursor/codec.js';
import type { FileQueryDeps } from './file-query.js';
import type { SchemaReadTally } from './schema-read-tally.js';
import type { Clock, Gate, GateLogger, GateObserver, IndexReader, SystemRunner, TemplateCatalog } from './types.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';

export interface SourceGateOptions {
  readonly mapping: MappingModel;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'>;
  readonly logger: GateLogger;
  readonly clock?: Clock;
  readonly observer?: GateObserver;
  /** Signs and checks page cursors; absent, the gate signs with a key of its own. */
  readonly cursors?: CursorCodec;
  /** The keys of the reference tokens of keyed entity types. */
  readonly referenceKeys?: ReferenceKeys;
  /** Where file queries get their text, from the Ask folder of the enterprise extension; absent, every file query is refused. */
  readonly fileQueries?: FileQueryDeps;
  /** The process's count of schema reads by trace. */
  readonly schemaReadTally?: SchemaReadTally;
  /** The types each source of the mapping declares, which a decision may restrict; absent, a decision that restricts any type is refused. */
  readonly declaredTypesOf?: DeclaredTypesOf;
  /** The limits saved for the sources, which reads are held to beside the mapping's. */
  readonly savedLimits?: SavedLimitsReader;
}

export interface SourceGate {
  readonly gate: Gate;
  readonly system: SystemRunner;
  readonly indexes: IndexReader;
  /** The catalog the gate validates against, which the routes that describe it read. */
  readonly catalog: TemplateCatalog;
  close(): Promise<void>;
}

/** The one place that joins the gate to the Neo4j adapter: it builds the executor from the mapping and the environment itself. */
export function createSourceGate(options: SourceGateOptions): SourceGate {
  const executor = createNeo4jExecutor({
    sources: options.mapping.sources,
    env: options.env,
    logger: options.logger,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
  try {
    const { gate, system, indexes, catalog } = assembleGate({
      mapping: options.mapping,
      seams: options.seams,
      executor,
      logger: options.logger,
      ...(options.cursors === undefined ? {} : { cursors: options.cursors }),
      ...(options.referenceKeys === undefined ? {} : { referenceKeys: options.referenceKeys }),
      ...(options.clock === undefined ? {} : { clock: options.clock }),
      ...(options.observer === undefined ? {} : { observer: options.observer }),
      ...(options.fileQueries === undefined ? {} : { fileQueries: options.fileQueries }),
      ...(options.schemaReadTally === undefined ? {} : { schemaReadTally: options.schemaReadTally }),
      ...(options.declaredTypesOf === undefined ? {} : { declaredTypesOf: options.declaredTypesOf }),
      ...(options.savedLimits === undefined ? {} : { savedLimits: options.savedLimits }),
    });
    return { gate, system, indexes, catalog, close: () => executor.close() };
  } catch (error) {
    void executor.close();
    throw error;
  }
}
