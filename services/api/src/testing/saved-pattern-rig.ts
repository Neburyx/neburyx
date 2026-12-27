import { rmSync } from 'node:fs';
import { afterAll } from 'vitest';
import type { AuditCounts, AuditEvent, AuditSink, ProfileExtension, ResolvedPrincipal } from '@neburyx/contracts';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import type { PatternHistory } from '../patterns/pattern-events.js';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import type { AssembleOptions } from '../gate/assemble.js';
import type { Identity } from '../identity/identity.js';
import type { CursorCodec } from '../gate/cursor/codec.js';
import type { PolicyProvider, Seams } from '../seams/seams.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryStoreWith, type MemoryAppStore, type MemoryAppStoreOptions } from './app-store.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { TemplateProbe } from '../graph/template-probes.js';
import type { MappingModel } from '../mapping/model.js';
import { lookupAnswer } from './held-elements.js';
import { TestExecutor } from './gate.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from './search-fixtures.js';
import { DERIVED_RULE } from './derived-fixtures.js';
import { LINKED_PRESET, LINKED_RELATIONSHIPS } from './linked-entities-fixtures.js';
import { baseSource, fileOf } from './mapping.js';
import { parseMapping } from '../mapping/load.js';
import { deriveReferenceKeys } from '../reference/keys.js';
import { testSourceGate } from './source-gate.js';
import { makeWebRoot } from './web-root.js';
import { versionedPolicy } from './versioned-policy.js';

/** The entities of the saved-pattern route tests: a maker with a filterable tier and a filterable personal phone, and a tool. */
export const PATTERN_ENTITIES = [
  { type: 'maker', label: 'Maker', stable_id: 'makerId', filterable: ['tier', 'phoneNum'], pii: [{ property: 'phoneNum', class: 'phone' }] },
  { type: 'tool', label: 'Tool', stable_id: 'toolId' },
  { type: 'shop', label: 'Shop', stable_id: 'shopId' },
  { type: 'handle', label: 'Handle', stable_id: 'handleNo', pii: [{ property: 'handleNo', class: 'phone' }] },
];
export const PATTERN_RELATIONSHIPS = [...LINKED_RELATIONSHIPS, { type: 'CALLS', from: 'handle', to: 'maker', stable_id: 'callId' }];
export const SHARED_PRESET = { id: 'shared-tools', name: 'Shared tools', template: 'shared-attribute', bind: { anchor: 'maker', attribute: 'tool', via: 'USES_TOOL' } };

const sourceOf = (id: string) => baseSource({ id, entities: PATTERN_ENTITIES, relationships: PATTERN_RELATIONSHIPS, derived: [DERIVED_RULE], patterns: [LINKED_PRESET, SHARED_PRESET] });

/** Two sources with the same mapping, so that a cursor of one can be tried on the other. */
export const SAVED_PATTERN_MAPPING = parseMapping(fileOf(sourceOf('demo'), sourceOf('second')), 'neburyx.yaml');

/** The keys of the application in these tests, so a test can make the token of a keyed type's value. */
export const TEST_KEYS = deriveReferenceKeys(Buffer.alloc(32, 7));

export const DEFINITION = { anchorType: 'maker', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker' }] };

export interface RecordingAudit {
  readonly sink: AuditSink;
  readonly events: AuditEvent[];
}

export function recordingAudit(): RecordingAudit {
  const events: AuditEvent[] = [];
  return {
    sink: checkedAuditSink({
      record: (event) => {
        events.push(event);
        return Promise.resolve();
      },
    }),
    events,
  };
}

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

/** An application on the memory store, with a recording audit sink, and an executor that fails the test on any call: the saved-pattern routes read no source. */
export interface PatternAppOptions extends MemoryAppStoreOptions {
  /** Another person: the application answers for this identity. */
  readonly identity?: Identity;
  /** A store to share (the rows of another person's application), and the cursor codec of both. */
  readonly sharing?: MemoryAppStore;
  readonly cursors?: CursorCodec;
  /** A signed-in person the application answers for, read at each request and decided by the given policy. */
  readonly person?: () => ResolvedPrincipal;
  /** The signed-in person as they are read again before a write or an answer; absent, they are not read again. */
  readonly personNow?: () => ResolvedPrincipal | undefined;
  /** A policy in place of the Community one. */
  readonly policy?: PolicyProvider;
  /** The audit sink refuses every event after recording it. */
  readonly auditFails?: boolean;
  /** The audit seam, in place of the recording sink. */
  readonly queuedAudit?: AuditSink;
  /** The policy refuses every source. */
  readonly deny?: boolean;
  /** The types a restricting policy is checked against; only a test gives them. */
  readonly declaredTypesOf?: AssembleOptions['declaredTypesOf'];
  /** Another mapping than the shared one (a mapping that changed), and what the source answers to a read: with it the executor answers instead of failing the test. */
  readonly mapping?: MappingModel;
  readonly answer?: (call: ExecuteCall) => Promise<ExecuteOutcome>;
  readonly probes?: ReadonlyMap<string, TemplateProbe>;
  readonly now?: () => Date;
  readonly grantsVersion?: () => number;
  /** The enterprise extension and whether its preview is on: the application then mounts its routes. */
  readonly extension?: ProfileExtension;
  readonly previewOn?: boolean;
  /** The lines the application's logger writes go here, when a test scans them. */
  readonly logLines?: string[];
  /** Where the events of the history go, and what `/readyz` counts of them. */
  readonly patternHistory?: PatternHistory;
  readonly auditCounts?: () => AuditCounts;
  /** Where the events of reads go, when a test reads them. */
  readonly readAudit?: AuditSink;
}

export async function patternApp(options: PatternAppOptions = {}) {
  const base: MemoryAppStore = options.sharing ?? memoryStoreWith(options);
  const store: MemoryAppStore = options.identity === undefined ? base : { ...base, localPrincipal: () => Promise.resolve((options.identity as Identity).principal) };
  const audit = recordingAudit();
  const mapping = options.mapping ?? SAVED_PATTERN_MAPPING;
  const [first] = mapping.sources;
  if (first === undefined) throw new Error('the mapping has no source');
  const executor = new TestExecutor(
    options.answer === undefined
      ? () => {
          throw new Error('a saved-pattern route called the source');
        }
      : withSchema(() => schemaAnswer(onlineIndexesOf(first)), (call) => Promise.resolve(lookupAnswer(call, mapping, options.answer)) as Promise<ExecuteOutcome>),
  );
  const sink: AuditSink = options.queuedAudit ?? (options.auditFails === true ? { record: (event) => audit.sink.record(event).then(() => Promise.reject(new Error('the store is down'))) } : audit.sink);
  const { person, personNow } = options;
  const seams: Seams = {
    ...communitySeams(),
    audit: sink,
    ...(options.readAudit === undefined ? {} : { readAudit: options.readAudit }),
    ...(options.grantsVersion === undefined ? {} : { policy: versionedPolicy(options.grantsVersion) }),
    ...(options.policy === undefined ? {} : { policy: options.policy }),
    ...(person === undefined ? {} : { principals: { resolve: () => Promise.resolve(person()), ...(personNow === undefined ? {} : { current: () => Promise.resolve(personNow()), again: () => Promise.resolve(personNow()) }) } }),
    ...(options.deny === true ? { policy: { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'no' }) } } : {}),
  };
  // the gate of a signed-in person is given their policy, or it reads their grants version as one nothing stands behind
  const declared = options.declaredTypesOf === undefined ? {} : { declaredTypesOf: options.declaredTypesOf };
  const defaults = communitySeams();
  const parts = testSourceGate(mapping, { executor, seams: person === undefined ? { policy: seams.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit } : seams, ...declared });
  const app = await buildApp({ webRoot, logger: createLogger({ write: (line: string) => void options.logLines?.push(line) }), store, mapping, gate: parts.gate, indexes: parts.indexes, seams, catalog: parts.catalog, ...(options.patternHistory === undefined ? {} : { patternHistory: options.patternHistory }), ...(options.auditCounts === undefined ? {} : { auditCounts: options.auditCounts }), referenceKeys: TEST_KEYS, ...declared, ...(options.extension === undefined ? {} : { extension: options.extension, previewOn: options.previewOn ?? true }), ...(options.cursors === undefined ? {} : { cursors: options.cursors }), ...(options.probes === undefined ? {} : { templateProbes: options.probes }), ...(options.now === undefined ? {} : { templateRunClock: options.now }) });
  return { app, store, audit, executor };
}

export type PatternApp = Awaited<ReturnType<typeof patternApp>>;

/** A second person, for the rule that a pattern is its owner's. */
export const OTHER_IDENTITY: Identity = { principal: { id: '0192f000-0000-7000-8000-000000000002', displayName: 'Another person', role: 'administrator' }, edition: 'community', identityMode: 'none' };

export const jsonHeaders = { 'content-type': 'application/json' };
export const codeOf = (response: { json(): unknown }): unknown => (response.json() as { error?: { code?: unknown } }).error?.code;
export const reasonOf = (response: { json(): unknown }): unknown => (response.json() as { error?: { details?: { reason?: unknown } } }).error?.details?.reason;
