import type { DegreeVerdicts } from '../source-test/usability.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openInvestigationResponseSchema, type AskClassifier, type AuditCounts, type CaseSummarizer, type PolicyProvider, type ProfileExtension, type PrincipalResolver, communityDecision, type ResolvedPrincipal } from '@neburyx/contracts';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { stringify } from 'yaml';
import { buildApp } from '../app.js';
import { createExportFileStore } from '../exports/store.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { redactItems } from '../gate/redact/index.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { effectiveRulesOf } from '../mapping/type-rules.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { queuedAudit } from './queued-audit.js';
import { communitySeams } from '../seams/community-seams.js';
import { notingRefusals } from '../seams/refusal-note.js';
import type { AuditEvent, AuditSink, Seams } from '../seams/seams.js';
import type { AppStore } from '../app-store.js';
import type { ServerSettings } from '../identity/server-settings.js';
import { memoryAppStore } from './app-store.js';
import { hidingRedact } from './derived-fixtures.js';
import { fileRules, ruledFileOf } from './file-rules.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from './gate.js';
import { baseSource, fileOf, type Json } from './mapping.js';
import type { FileQueryDeps } from '../gate/file-query.js';
import { plainNode, plainRelationship } from './normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from './search-fixtures.js';
import { gateLoggerInto, testSourceGate } from './source-gate.js';
import { makeWebRoot } from './web-root.js';
import { versionedPolicy } from './versioned-policy.js';
import type { WatchlistRegistry } from '../watchlists/registry.js';
import type { SwitchLook } from '../settings/switches.js';

export const exportWebRoot = makeWebRoot();

const ENTITIES = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', title: '{ownerName}', pii: [{ property: 'ownerName', class: 'name' }] },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' },
];
const RELATIONSHIPS = [{ type: 'MADE_FROM', from: 'widget', to: 'gadget', stable_id: 'linkId' }];

export const exportMapping = (extra: { readonly database?: string; readonly widgetMapping?: Readonly<Record<string, unknown>>; readonly gadgetMapping?: Readonly<Record<string, unknown>>; readonly linkMapping?: Readonly<Record<string, unknown>>; readonly synthetic?: boolean; readonly descriptions?: Readonly<Record<string, string>>; readonly userConcurrency?: number; readonly requestsPerMinute?: number; readonly retention?: { readonly exports_days: number }; readonly derived?: readonly Readonly<Record<string, unknown>>[]; readonly patterns?: readonly Readonly<Record<string, unknown>>[]; readonly vault?: boolean; readonly secondSource?: boolean; readonly entities?: ExportRigOptions['entities']; readonly moreEntities?: readonly Json[]; readonly moreRelationships?: readonly Json[]; readonly hiddenTypes?: Json } = {}) => {
  const described = <T extends { readonly type: string }>(rows: readonly T[]) => rows.map((row) => (extra.descriptions?.[row.type] === undefined ? row : { ...row, description: extra.descriptions[row.type] }));
  const entities = ENTITIES.map((entity) => (entity.type === 'widget' && extra.widgetMapping !== undefined ? { ...entity, ...extra.widgetMapping } : entity.type === 'gadget' && extra.gadgetMapping !== undefined ? { ...entity, ...extra.gadgetMapping } : entity));
  const vault = extra.vault === true ? { entities: [{ type: 'vault', label: 'Vault', stable_id: 'vaultId' }], relationships: [{ type: 'STORED_IN', from: 'widget', to: 'vault', stable_id: 'storeId' }] } : { entities: [], relationships: [] };
  const source = baseSource({ id: 'demo', ...(extra.database === undefined ? {} : { database: extra.database }), ...(extra.synthetic === undefined ? {} : { synthetic: extra.synthetic }), entities: [...described(entities), ...vault.entities, ...(extra.entities ?? []), ...(extra.moreEntities ?? [])], relationships: [...described(RELATIONSHIPS.map((row) => (extra.linkMapping === undefined ? row : { ...row, ...extra.linkMapping }))), ...vault.relationships, ...(extra.moreRelationships ?? [])], ...(extra.hiddenTypes === undefined ? {} : { hidden_types: extra.hiddenTypes }), ...(extra.userConcurrency === undefined && extra.requestsPerMinute === undefined ? {} : { budgets: { ...(extra.userConcurrency === undefined ? {} : { user_concurrency: extra.userConcurrency }), ...(extra.requestsPerMinute === undefined ? {} : { requests_per_minute: extra.requestsPerMinute }) } }), ...(extra.derived === undefined ? {} : { derived: extra.derived }), ...(extra.patterns === undefined ? {} : { patterns: extra.patterns }) });
  const sources = extra.secondSource === true ? [source, { ...source, id: 'second' }] : [source];
  const unruled = extra.retention === undefined ? fileOf(...sources) : stringify({ sources, retention: extra.retention }, { aliasDuplicateObjects: false, blockQuote: false });
  const text = extra.hiddenTypes === undefined ? unruled : ruledFileOf(...sources);
  return parseMapping(text, 'neburyx.yaml');
};

export const widget = (id: string, name = 'Ana Silva', extra: Readonly<Record<string, unknown>> = {}) => plainNode(['Widget'], { widgetId: id, ownerName: name, ...extra }, `4:s:${id}`);
export const gadget = (id = 'GT-1') => plainNode(['Gadget'], { gadgetId: id }, `4:s:${id}`);
const link = (id: string, from = 'W-1', extra: Readonly<Record<string, unknown>> = {}) => ({ r: plainRelationship('MADE_FROM', widget(from), gadget(), { linkId: id, ...extra }, `5:s:${id}`), a: widget(from), b: gadget() });
export const el = (entityType: string, stableId: string) => ({ sourceId: 'demo', entityType, stableId });
export const linkRef = (id: string) => ({ sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: id });
export const aggregateRef = (from: string, to = 'GT-1') => ({ sourceId: 'demo', aggregate: { type: 'MADE_FROM', from: el('widget', from), to: el('gadget', to) } });
export const derivedRef = (ruleId: string, from: string, to: string) => ({ sourceId: 'demo', derived: { ruleId, from: el('widget', from), to: el('widget', to) } });

/** A rule that joins two widgets made from the same gadget. */
export const SAME_GADGET_RULE = { id: 'same-gadget', from: 'widget', to: 'widget', via: ['MADE_FROM', 'gadget', 'MADE_FROM'], rule_version: 3 };

/** The stable IDs of the two ends a read of one aggregate or one derived relationship was given, in order. */
export const endIdsOf = (call: ExecuteCall): readonly string[] => {
  const ends = call.parameters['ends'];
  return Array.isArray(ends) ? ends.map((end: { readonly stableId: string }) => end.stableId) : [];
};

/** The row of the aggregate sample read: the widget and the gadget, and one member. */
export const aggregateSampleRow = (from: string, to: string) => ({ a: widget(from), b: gadget(to), sample: [{ t: { $type: 'dateTime', value: '2026-10-01T08:00:00Z' } }] });

/** The row of the derived support read: the path from one widget to the other through the gadget both are made from. */
export function sameGadgetChain(from: string, to: string, via = 'GT-1') {
  const start = widget(from);
  const middle = gadget(via);
  const end = widget(to);
  return {
    p: {
      $type: 'path' as const,
      start,
      segments: [
        { relationship: plainRelationship('MADE_FROM', start, middle, { linkId: `${from}-${via}` }, `5:s:${from}-${via}`), end: middle },
        { relationship: plainRelationship('MADE_FROM', end, middle, { linkId: `${to}-${via}` }, `5:s:${to}-${via}`), end },
      ],
    },
  };
}

export interface ExportRigOptions {
  /** The key that signs and seals what the application hands a browser; random without it. */
  readonly signingKey?: Buffer;
  /** Keys merged into the widget type of the mapping, such as `display` or `property_display`. */
  readonly widgetMapping?: Readonly<Record<string, unknown>>;
  /** Keys merged into the gadget type of the mapping, such as `analysis_role`. */
  readonly gadgetMapping?: Readonly<Record<string, unknown>>;
  /** Keys merged into the relationship type of the mapping, such as `observed_at`. */
  readonly linkMapping?: Readonly<Record<string, unknown>>;
  /** The source's patterns in the mapping: presets and built-in definitions, in the pack's order. */
  readonly patterns?: readonly Readonly<Record<string, unknown>>[];
  /** The widget a relationship starts at, and the properties it holds beside its ID, by its ID. */
  readonly linkFrom?: (id: string) => string;
  readonly linkProps?: (id: string) => Readonly<Record<string, unknown>>;
  /** Properties a widget holds beside its ID and owner's name, by its ID. */
  readonly widgetProps?: (id: string) => Readonly<Record<string, unknown>>;
  /** The `synthetic` flag of the source in the mapping; absent, the mapping does not set it. */
  readonly synthetic?: boolean;
  readonly widgets?: readonly string[] | ((id: string) => boolean);
  readonly links?: readonly string[];
  readonly name?: (id: string) => string;
  readonly userConcurrency?: number;
  readonly requestsPerMinute?: number;
  /** A description for a type of the mapping, by the name of the type. */
  readonly descriptions?: Readonly<Record<string, string>>;
  readonly retention?: { readonly exports_days: number };
  /** The derived rules of the source in the mapping. */
  readonly derived?: readonly Readonly<Record<string, unknown>>[];
  /** Entity types of the mapping beside the widget and the gadget, such as one a person is not shown. */
  readonly entities?: readonly Readonly<Record<string, unknown>>[];
  /** A second source, `second`, mapped as `demo` is. */
  readonly secondSource?: boolean;
  /** Types of the mapping besides the widget, the gadget and the relationship between them. */
  readonly moreEntities?: readonly Json[];
  readonly moreRelationships?: readonly Json[];
  /** `hidden_types` of the source: the application and its gate then answer under the shipped role policy and this file, in place of `policy` and `declaredTypesOf`. */
  readonly hiddenTypes?: Json;
  /** The same policy over a file with no rule. */
  readonly shippedPolicy?: boolean;
  /** With `hiddenTypes`: the record of the rules holds those of the file, and each decision asks it. */
  readonly recordedRules?: boolean;
  readonly deny?: () => boolean;
  /** The policy of the application and its gate, in place of the one that only allows or denies. */
  readonly policy?: PolicyProvider;
  /** A policy of the gate's own, when it is not the application's. */
  readonly gatePolicy?: PolicyProvider;
  /** The types a policy may name for this mapping. */
  readonly declaredTypesOf?: DeclaredTypesOf;
  /** With it the application keeps degree previews, which coverage is then counted from. */
  readonly degreeVerdicts?: DegreeVerdicts;
  /** Receives every log line of the application under test. */
  readonly logLines?: string[];
  /** Receives every line the gate logs; without it they are dropped. */
  readonly gateLogLines?: string[];
  /** The person's grants counter, which the test moves: the application and its gate answer under the version it gives. */
  readonly grantsVersion?: () => number;
  /** The database the source of the mapping names, which is part of its identity: two rigs of different databases are one source that was re-pointed. */
  readonly database?: string;
  /** Where the export files are kept, in place of a directory of the rig's own: with `store`, a second start finds the files of the first. The test removes it. */
  readonly exportDirectory?: string;
  /** The store of the application, in place of the one in memory: two rigs over one store are two starts of the application over one database. */
  readonly store?: AppStore;
  readonly hideNode?: string;
  /** The stable ID of an entity the person may read but not export. */
  readonly unexportableNode?: string;
  readonly failAudit?: (action: string) => boolean;
  /** The application's audit member is the sink itself and not the queue in front of it: for the tests of the enterprise routes whose own handling of a failed event is rewritten with the queue. */
  readonly directAudit?: boolean;
  /** The application's audit member, for a test that builds the queue over its own store; takes the place of the queue the rig builds. */
  readonly auditMember?: AuditSink;
  /** What `GET /readyz` counts of the queues the test builds itself. */
  readonly auditCounts?: () => AuditCounts;
  readonly answer?: (call: ExecuteCall) => ExecuteOutcome | Promise<ExecuteOutcome> | undefined;
  /** What the source makes of an answer before it sends it, for a source that does not do as a statement asks. */
  readonly tamper?: (outcome: ExecuteOutcome, call: ExecuteCall) => ExecuteOutcome | Promise<ExecuteOutcome>;
  /** With it the mapping declares a third type, `vault`, and a relationship type to it, `STORED_IN`, which no other case reads, for a policy to hide. */
  readonly vault?: boolean;
  /** The approved lists a screening compares against; none without it. */
  readonly watchlists?: WatchlistRegistry;
  /** The stored file queries of an Ask folder, so the gate runs them. */
  readonly fileQueries?: FileQueryDeps;
  /** The extension and the switch of the application under test, and the summarizer its seams hold. */
  readonly extension?: ProfileExtension;
  /** The sign-in code and the server settings, for the tests of what a request under a session must show. */
  readonly signIn?: { readonly identity: ProfileExtension; readonly server: ServerSettings };
  readonly previewOn?: boolean;
  /** What the console says of the AI features, in place of a saved settings table. */
  readonly switchLook?: SwitchLook;
  readonly caseSummarizer?: CaseSummarizer;
  /** In place of the classifier the extension brings. */
  readonly askClassifier?: AskClassifier;
  /** Who each request is made by, in place of the one local person. */
  readonly principals?: PrincipalResolver;
  /** The person the application answers for; a role or an id other than the local one. */
  readonly principal?: () => { readonly role?: 'administrator' | 'investigator' | 'viewer' | null; readonly id?: string; readonly grantsVersion?: number; readonly grants?: ResolvedPrincipal['grants'] };
  /** With `principal`: the policy also answers what the person may do, by their role (a Viewer may explore and nothing else), or cannot answer at all. */
  readonly capabilities?: () => 'by-role' | Error;
}

/** The stable IDs a batched read was given, in order; the scripted source answers a row for each one it holds, with the position of the ID in the list. */
export const idsOf = (call: ExecuteCall): readonly string[] => {
  const refs = call.parameters['refs'];
  return Array.isArray(refs) ? refs.map((entry: { readonly stableId: string }) => entry.stableId) : [];
};

const json = { 'content-type': 'application/json' };
let sequence = 0;

export async function startExportRig(options: ExportRigOptions = {}) {
  const mapping = exportMapping({ ...(options.database === undefined ? {} : { database: options.database }), ...(options.widgetMapping === undefined ? {} : { widgetMapping: options.widgetMapping }), ...(options.gadgetMapping === undefined ? {} : { gadgetMapping: options.gadgetMapping }), ...(options.linkMapping === undefined ? {} : { linkMapping: options.linkMapping }), ...(options.synthetic === undefined ? {} : { synthetic: options.synthetic }), ...(options.descriptions === undefined ? {} : { descriptions: options.descriptions }), ...(options.userConcurrency === undefined ? {} : { userConcurrency: options.userConcurrency }), ...(options.requestsPerMinute === undefined ? {} : { requestsPerMinute: options.requestsPerMinute }), ...(options.retention === undefined ? {} : { retention: options.retention }), ...(options.derived === undefined ? {} : { derived: options.derived }), ...(options.entities === undefined ? {} : { entities: options.entities }), ...(options.patterns === undefined ? {} : { patterns: options.patterns }), ...(options.secondSource === true ? { secondSource: true } : {}), ...(options.vault === true ? { vault: true } : {}), ...(options.moreEntities === undefined ? {} : { moreEntities: options.moreEntities }), ...(options.moreRelationships === undefined ? {} : { moreRelationships: options.moreRelationships }), ...(options.hiddenTypes === undefined ? {} : { hiddenTypes: options.hiddenTypes }) });
  const record = options.recordedRules === true ? () => Promise.resolve({ rules: effectiveRulesOf(mapping), unreadable: new Set<string>() }) : undefined;
  const ruled = options.hiddenTypes === undefined && options.shippedPolicy !== true ? undefined : fileRules(mapping, record);
  const declaredTypesOf = ruled?.declaredTypesOf ?? options.declaredTypesOf;
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has a source');
  const known = (id: string): boolean => (typeof options.widgets === 'function' ? options.widgets(id) : (options.widgets ?? ['W-1', 'W-2']).includes(id));
  const scripted = async (call: ExecuteCall): Promise<ExecuteOutcome> => {
    const custom = options.answer?.(call);
    if (custom !== undefined) return custom;
    if (call.templateId === 'entity-load') {
      const id = String(call.parameters['stableId']);
      if (known(id)) return { status: 'rows', rows: [{ n: widget(id, options.name?.(id) ?? 'Ana Silva', options.widgetProps?.(id)) }] };
      return { status: 'rows', rows: [] };
    }
    const ids = idsOf(call);
    if (call.templateId === 'entity-load-many') {
      const refs = call.parameters['refs'];
      const entityType = String(call.parameters['entityType'] ?? (Array.isArray(refs) ? (refs[0] as { entityType?: string } | undefined)?.entityType : undefined));
      return { status: 'rows', rows: ids.flatMap((id, i) => (entityType === 'gadget' ? (id === 'GT-1' ? [{ i, dup: false, n: gadget() }] : []) : entityType === 'widget' && known(id) ? [{ i, dup: false, n: widget(id, options.name?.(id) ?? 'Ana Silva', options.widgetProps?.(id)) }] : [])) };
    }
    if (call.templateId === 'edge-load-many') return { status: 'rows', rows: ids.flatMap((id, i) => ((options.links ?? []).includes(id) ? [{ i, dup: false, ...link(id, options.linkFrom?.(id), options.linkProps?.(id)) }] : [])) };
    return { status: 'rows', rows: [] };
  };
  const tamper = options.tamper;
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), tamper === undefined ? scripted : async (call) => tamper(await scripted(call), call)));
  const events: AuditEvent[] = [];
  const stored: AuditSink = checkedAuditSink({
    record: (event) => {
      if (options.failAudit?.(event.action) === true) return Promise.reject(new Error('the sink is down'));
      events.push(event);
      return Promise.resolve();
    },
  });
  const queued = queuedAudit(stored);
  const defaults = communitySeams();
  const versioned = options.grantsVersion === undefined ? undefined : versionedPolicy(options.grantsVersion, () => options.deny?.() !== true);
  const seams: Pick<Seams, 'policy' | 'coordinator' | 'audit' | 'privilegedAudit' | 'readAudit'> = {
    policy: ruled?.policy ?? options.policy ?? versioned ?? {
      ...defaults.policy,
      authorizeSource: () => Promise.resolve(options.deny?.() === true ? { allowed: false, reason: 'no' } : { allowed: true }),
      ...(options.capabilities === undefined ? {} : { decidePerson: () => {
        const answer = options.capabilities?.();
        if (answer instanceof Error) return Promise.reject(answer);
        const role = options.principal?.().role;
        if (role === null) return Promise.resolve({ allowed: false as const, reason: 'no-role' as const });
        return Promise.resolve(role === 'viewer' ? { ...communityDecision(), capabilities: ['explore' as const] } : communityDecision());
      } }),
    },
    coordinator: defaults.coordinator,
    audit: notingRefusals(options.auditMember ?? (options.directAudit === true ? stored : queued.audit)),
    privilegedAudit: stored,
    // a test that builds its own audit member keeps the reads on it too
    readAudit: notingRefusals(options.auditMember ?? stored),
  };
  const forbidExport = (items: readonly Record<string, unknown>[], context: Parameters<typeof redactItems>[1]) =>
    redactItems(
      items.map((item) => {
        const nodes = item['nodes'];
        return Array.isArray(nodes) ? { ...item, nodes: nodes.map((node: { ref: { stableId: string }; authorization: object }) => (node.ref.stableId === options.unexportableNode ? { ...node, authorization: { ...node.authorization, canExport: false } } : node)) } : item;
      }),
      context,
    );
  const redact = options.hideNode !== undefined ? hidingRedact(options.hideNode, redactItems) : options.unexportableNode !== undefined ? forbidExport : undefined;
  const parts = testSourceGate(mapping, { executor, seams: { ...seams, policy: options.gatePolicy ?? seams.policy }, referenceKeys: TEST_REFERENCE_KEYS, ...(redact === undefined ? {} : { redact }), ...(options.fileQueries === undefined ? {} : { fileQueries: options.fileQueries }), ...(declaredTypesOf === undefined ? {} : { declaredTypesOf }), ...(options.gateLogLines === undefined ? {} : { logger: gateLoggerInto(options.gateLogLines) }) });
  const directory = options.exportDirectory ?? join(mkdtempSync(join(tmpdir(), 'nbx-export-rig-')), 'exports');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const files = createExportFileStore(directory);
  const memory = memoryAppStore();
  const store = options.store ?? memory;
  if (options.principal !== undefined) {
    const original = store.localPrincipal.bind(store);
    store.localPrincipal = async () => {
      const principal = await original();
      const { role, id, grantsVersion, grants } = options.principal?.() ?? {};
      return { ...principal, ...(role === undefined ? {} : { role }), ...(id === undefined ? {} : { id }), ...(grantsVersion === undefined ? {} : { grantsVersion }), ...(grants === undefined ? {} : { grants }) };
    };
  }
  const app = await buildApp({
    webRoot: exportWebRoot,
    logger: createLogger({ write: (line) => void options.logLines?.push(line) }),
    store,
    mapping,
    gate: parts.gate,
    seams: { ...defaults, ...seams, ...(options.caseSummarizer === undefined ? {} : { caseSummarizer: options.caseSummarizer }), ...(options.askClassifier === undefined ? {} : { askClassifier: options.askClassifier }), ...(options.principals === undefined ? {} : { principals: options.principals }) },
    referenceKeys: TEST_REFERENCE_KEYS,
    exportFiles: files,
    declaredTypesOf,
    ...(options.degreeVerdicts === undefined ? {} : { degreeVerdicts: options.degreeVerdicts }),
    ...options.signIn,
    ...(options.signingKey === undefined ? {} : { signingKey: options.signingKey }),
    ...(options.extension === undefined ? {} : { extension: options.extension, previewOn: options.previewOn ?? true }),
    ...(options.switchLook === undefined ? {} : { switchLook: options.switchLook }),
    ...(options.auditCounts === undefined ? {} : { auditCounts: options.auditCounts }),
    ...(options.watchlists === undefined ? {} : { watchlists: options.watchlists }),
  });
  await store.syncSources(mapping.sources);

  const open = async (sourceId = 'demo') => {
    const response = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId, entity: { sourceId, entityType: 'widget', stableId: 'W-1' } } });
    return openInvestigationResponseSchema.parse(response.json()).investigation;
  };
  const newKey = (): string => `key-${String((sequence += 1)).padStart(12, '0')}-abcdef`;
  const create = (id: string, body: unknown, key: string | null = newKey()) => app.inject({ method: 'POST', url: `/v1/investigations/${id}/exports`, headers: { ...json, ...(key === null ? {} : { 'idempotency-key': key }) }, payload: body as object });
  const get = (id: string) => app.inject({ method: 'GET', url: `/v1/exports/${id}` });
  const download = (id: string, mask?: boolean) => app.inject({ method: 'GET', url: `/v1/exports/${id}/download${mask === undefined ? '' : `?mask=${String(mask)}`}` });
  const stop = async () => {
    await app.close();
    if (options.exportDirectory === undefined) rmSync(directory, { recursive: true, force: true });
  };
  // `store` stays the one in memory, whose extra members the tests of exports read; a store given in the options is the application's own
  return { app, store: memory, files, directory, events, executor, mapping, gate: parts.gate, open, create, get, download, newKey, stop };
}

export type ExportRig = Awaited<ReturnType<typeof startExportRig>>;
