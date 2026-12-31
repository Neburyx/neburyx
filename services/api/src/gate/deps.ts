import type { DeclaredTypesOf } from '../identity/source-decision.js';
import type { Restriction } from '../mapping/narrow.js';
import type { Seams } from '../seams/seams.js';
import type { ReferenceKeys } from '../reference/keys.js';
import type { ReadExecutor } from './executor.js';
import type { CursorCodec } from './cursor/codec.js';
import type { NormalizeModel } from './normalize/model.js';
import type { FileQueryDeps } from './file-query.js';
import type { SchemaReadTally } from './schema-read-tally.js';
import type { Budgets, Clock, GateContext, GateLogger, GateObserver, Item, SourceAllowlist, TemplateCatalog } from './types.js';

export interface GateDeps {
  readonly seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'readAudit'>;
  readonly catalog: TemplateCatalog;
  readonly executor: ReadExecutor;
  /** The budgets the mapping file gives the source, with no saved limits. */
  readonly budgetsFor: (sourceId: string) => Budgets;
  /** The budgets a read is held to under the source's saved limits, `unavailable` where they cannot be read, and undefined for a read of the system that holds no answer of them. Absent, nothing is ever saved. */
  readonly budgetsInForce?: (sourceId: string, read: { readonly system: boolean; readonly traceId: string }) => Promise<Budgets | 'unavailable' | undefined>;
  /** What the gate validates, writes and reads the answer with: the source's mapping without what the restriction hides. */
  readonly allowlistFor: (sourceId: string, restriction?: Restriction) => SourceAllowlist;
  readonly modelFor: (sourceId: string, restriction?: Restriction) => NormalizeModel;
  readonly cursors: CursorCodec;
  /** The keys of the reference tokens of keyed entity types. */
  readonly references: ReferenceKeys;
  /** Given by a test only: the types a decision may then restrict. */
  readonly declaredTypesOf?: DeclaredTypesOf | undefined;
  /** The identity of a source as the application holds it now (what an investigation records); absent, a read log entry names none. */
  readonly sourceIdentityHash?: (sourceId: string) => string;
  readonly redact: (items: readonly Item[], context: GateContext) => readonly Item[];
  readonly clock: Clock;
  readonly logger: GateLogger;
  readonly observer?: GateObserver | undefined;
  /** Where a file query's text comes from, and how it is checked again; absent, every file query is refused. */
  readonly fileQueries?: FileQueryDeps | undefined;
  /** How long a trace reuses its schema read of a source; absent, the gate's own time. 0 makes every read its own, as the canary of the tests that count schema reads. */
  readonly schemaReadReuseMs?: number | undefined;
  /** Where each schema read that settles is counted for its trace; absent, none is counted. */
  readonly schemaReadTally?: SchemaReadTally | undefined;
}
