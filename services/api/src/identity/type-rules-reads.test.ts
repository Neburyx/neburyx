import { edgeRefSegmentOf, sourceLinkSegmentOf, type ProfileExtension } from '@neburyx/contracts';
import { createPolicyExtension } from '@neburyx/ee-policy';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pino from 'pino';
import { stringify } from 'yaml';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { assembleGate } from '../gate/assemble.js';
import type { SourceGate, SourceGateOptions } from '../gate/source-gate.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { loadMappingFile } from '../mapping/load.js';
import type { EffectiveRules } from '../mapping/type-rules.js';
import { start } from '../start.js';
import { memoryStoreWith } from '../testing/app-store.js';
import { documentsRulesRefusal } from '../testing/openapi-refusals.js';
import { TestExecutor } from '../testing/gate.js';
import { HIDDEN_READ_REGISTER, RULE_FILE_SUITE } from '../testing/hidden-read-register.js';
import { portOf } from '../testing/raw-request.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { destinationOf, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { MEMORY_TRANSACTION } from '../testing/memory-transaction.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';
import { RULED_SOURCE, ruledWorld } from '../testing/type-rules-world.js';
import { makeWebRoot } from '../testing/web-root.js';
import { ruleChangesOf } from '../type-rules/changes.js';
import { runTypeRulesCommand } from '../type-rules/command.js';

type Role = 'administrator' | 'investigator' | 'viewer';

const RULE = { investigator: { entities: ['vault'], relationships: ['KNOWS'] } };
/** Every name of what the rule hides: the types, what only they have, the rules and patterns through them and the values their elements hold. */
const HIDDEN = /vault|stash|KNOWS|KEPT_IN|OPENS|known.people|acquainted|secret/iu;
/** A type no rule names, hidden all the same because it has the label of one that is. */
const SHARING = { type: 'stash', label: 'Vault', stable_id: 'stashId' };
const DATABASE_URL = 'postgres://app_user@db.example.test:5432/neburyx';
const HOST = 'localhost:8080';

const folder = mkdtempSync(join(tmpdir(), 'nbx-ruled-reads-'));
const webRoot = makeWebRoot();
afterAll(() => {
  for (const each of [folder, webRoot]) rmSync(each, { recursive: true, force: true });
  removeLookupFolders();
});

function written(name: string, rule: Readonly<Record<string, typeof RULE.investigator>> | undefined, over: Readonly<Record<string, unknown>> = {}): string {
  const file = join(folder, `${name}.yaml`);
  const source = { ...RULED_SOURCE, ...over, ...(rule === undefined ? {} : { hidden_types: rule }) };
  writeFileSync(file, stringify({ auth: USER_BASED, server: { public_url: `http://${HOST}` }, sources: [source] }, { aliasDuplicateObjects: false, blockQuote: false }));
  return file;
}

/** What `neburyx type-rules record` leaves in a database that held nothing, for the start check of the application that follows. */
async function recorded(file: string): Promise<EffectiveRules> {
  let held: EffectiveRules = {};
  const printed: string[] = [];
  const exitCode = await runTypeRulesCommand(['record'], { DATABASE_URL, NEBURYX_CONFIG: file }, {
    stdout: { write: (text) => printed.push(text) },
    stderr: { write: (text) => printed.push(text) },
    openRecorder: () => ({
      recordRules: async (rules, sourceIds, beforeCommit) => {
        const changes = ruleChangesOf(held, rules, sourceIds);
        await beforeCommit(changes, MEMORY_TRANSACTION);
        held = rules;
        return changes;
      },
      close: () => Promise.resolve(),
    }),
    openAuditStore: () => createMemoryAuditStore(),
  });
  expect(exitCode, printed.join('')).toBe(0);
  return held;
}

const lookupFile = makeLookupFile(
  lookupFileText(
    destinationOf({ id: 'people', fields: [{ entityType: 'person', property: 'name', parameter: 'person_name' }, { entityType: 'item', property: 'name', parameter: 'item_name' }] }),
    destinationOf({ id: 'vaults', fields: [{ entityType: 'vault', property: 'name', parameter: 'vault_name' }] }),
  ),
);

interface Recorded {
  readonly file: string;
  readonly held: EffectiveRules;
}

/** A file with the rule, recorded as the command records it; the same file without it; with pages of two; and with a second type on the hidden label. */
let ruled: Recorded;
let plain: Recorded;
let paged: Recorded;
let pagedPlain: Recorded;
let sharing: Recorded;
beforeAll(async () => {
  const entities = RULED_SOURCE['entities'];
  const record = async (file: string): Promise<Recorded> => ({ file, held: await recorded(file) });
  ruled = await record(written('ruled', RULE));
  plain = await record(written('plain', undefined));
  paged = await record(written('paged', RULE, { budgets: { max_page: 2 } }));
  pagedPlain = await record(written('paged-plain', undefined, { budgets: { max_page: 2 } }));
  sharing = await record(written('sharing', RULE, { entities: [...(Array.isArray(entities) ? entities : []), SHARING] }));
});

interface Reply {
  readonly status: number;
  readonly body: string;
}

type Send = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, extra?: Readonly<Record<string, string>>) => Promise<Reply>;
type Ask = (send: Send) => Promise<Reply>;

/** An application database whose recorded rules are those of the file the latest start was given, so that two starts of one test share what was saved. */
function database() {
  let held: EffectiveRules = {};
  // one deployment key, so that two applications tag the same answer alike
  const store = Object.assign(memoryStoreWith({
    get recordedRules() {
      return held;
    },
  }), { referenceKey: () => Promise.resolve(Buffer.alloc(32, 7)) });
  // where the files of exports are kept, which outlive a start as the database does
  const exports = mkdtempSync(join(folder, 'exports-'));
  return { store, exports, record: (rules: EffectiveRules): void => void (held = rules) };
}

interface Starting {
  readonly rules?: Recorded;
  /** Absent, a new one. */
  readonly database?: ReturnType<typeof database>;
  /** From the request after this many, every read of data is answered by `answer` in place of the source. */
  readonly failing?: { readonly after: number; readonly answer: (call: ExecuteCall) => Promise<ExecuteOutcome> };
  /** From the request after this many, the database holds other rules than the file. */
  readonly differingAfter?: number;
  /** What the source holds; absent, the hidden elements too. */
  readonly holding?: 'everything' | 'nothing hidden';
  /** From the request after this many, the client closes the connection once the request reads data. */
  readonly cancelling?: { readonly after: number; readonly reading: (call: ExecuteCall) => void };
}

/** The reads that check the source itself, which run at the start and on a source test and are made for no person. */
const SYSTEM_READS = new Set(['capabilities', 'privileges', 'schema-tokens', 'degree-probe', 'stable-id-duplicates']);
/** The check of which indexes are online, which every read of data waits for and which names no type. */
const SCHEMA_READ = 'schema-indexes';

/** The statements of the reads made for a request, with their parameters, in an order that does not depend on which finished first. */
const sentBy = (calls: readonly ExecuteCall[]): readonly string[] => calls.filter((call) => !SYSTEM_READS.has(call.templateId)).map((call) => JSON.stringify([call.templateId, call.cypher, call.parameters])).sort();

/** A condition a statement refuses a label with. */
const REFUSAL = /NOT \w+:`|any\(n IN nodes|all\(x IN nodes/;

/** The application as `neburyx start` builds it from the file: the shipped role policy, the start check and the real gate, over a source that answers each statement as it reads. */
async function application(options: Starting = {}) {
  const { file, held } = options.rules ?? ruled;
  const [source] = loadMappingFile(file).sources;
  if (source === undefined) throw new Error('the file has no source');
  let role: Role = 'investigator';
  const people: Readonly<Record<Role, string>> = { administrator: '0192f000-0000-7000-8000-0000000000a1', investigator: '0192f000-0000-7000-8000-0000000000a2', viewer: '0192f000-0000-7000-8000-0000000000a3' };
  const signedIn = () => Promise.resolve({ id: people[role], displayName: `Person ${role}`, role, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: true }] });
  const principals = { resolve: signedIn, again: signedIn, current: signedIn };
  // who a request is from is stood in for, so no sign-in is made; the policy is the shipped one
  const identity = async (): Promise<ProfileExtension> => ({
    ...createIdentityExtension(),
    openStores: () => ({ close: () => Promise.resolve() }),
    // no database is behind these requests, and no source has saved limits
    sourceLimits: () => ({ current: () => Promise.resolve(new Map()), versions: () => Promise.resolve([]), save: () => Promise.resolve({ outcome: 'stale' as const }) }),
    configure: () => Promise.resolve({ ok: true }),
    principalResolver: () => principals,
    requestGuard: () => ({ allows: () => true, allowsNavigation: () => true, accepted: () => Promise.resolve(), sessionProof: () => undefined, preSession: () => ({ cookie: undefined, proof: '' }) }),
    policyProvider: createPolicyExtension().policyProvider,
  });
  const world = ruledWorld(source, options.holding);
  let sent = 0;
  let abandon = (): void => undefined;
  const isData = (call: ExecuteCall): boolean => !SYSTEM_READS.has(call.templateId) && call.templateId !== SCHEMA_READ;
  const executor = new TestExecutor((call) => {
    const { failing, cancelling } = options;
    if (failing !== undefined && sent > failing.after && isData(call)) return failing.answer(call);
    if (cancelling === undefined || sent <= cancelling.after || !isData(call)) return world.respond(call);
    cancelling.reading(call);
    // as the adapter ends a cancelled read: when the read's signal aborts, which the closed connection does
    return new Promise((resolve) => {
      if (call.signal?.aborted === true) return resolve({ status: 'cancelled' });
      call.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
      abandon();
    });
  });
  const openSourceGate = ({ env: _env, ...given }: SourceGateOptions): SourceGate => ({ ...assembleGate({ ...given, executor }), close: () => Promise.resolve() });
  const lines: string[] = [];
  const errors: string[] = [];
  const { store, exports, record } = options.database ?? database();
  record(held);
  const result = await start(
    { DATABASE_URL, NEBURYX_CONFIG: file, NEBURYX_LOOKUP_CONFIG: lookupFile, ...TOTP_ENVIRONMENT, DEMO_USER: 'u', DEMO_PASSWORD: 'p' },
    {
      stderr: { write: (text) => errors.push(text) },
      logger: pino({ level: 'trace' }, { write: (line: string) => void lines.push(line) }),
      defaultWebRoot: webRoot,
      defaultExportDirectory: exports,
      portOverride: 0,
      openStore: () => store,
      openAuditStore: () => createMemoryAuditStore(),
      tasks: [],
      extensionLoader: { load: () => Promise.resolve({ name: 'none', routeGroups: [] }), loadIdentity: identity },
      openSourceGate,
      startupProblem: () => undefined,
      pingIntervalMs: 3_600_000,
    },
  );
  if (!('app' in result)) throw new Error(errors.join(''));
  lines.length = 0;
  const completed = (): number => lines.filter((line) => line.includes('request.completed')).length;
  /** Sends over a real connection, and closes it when the request reads data. */
  const overConnection = async (method: string, url: string, headers: Record<string, string>, text: string): Promise<Reply> => {
    const before = completed();
    const reply = await new Promise<Reply>((resolve) => {
      const request = httpRequest({ host: '127.0.0.1', port: portOf(result.app), method, path: url, headers: { ...headers, ...(text === '' ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }) } }, (response) => {
        const received: Buffer[] = [];
        response.on('data', (chunk: Buffer) => received.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(received).toString('utf8') }));
      });
      request.on('error', () => undefined);
      abandon = () => {
        request.destroy();
        resolve({ status: 0, body: '' });
      };
      request.end(text);
    });
    await vi.waitFor(() => expect(completed()).toBeGreaterThan(before), { timeout: 10_000 });
    return reply;
  };
  const as = (who: Role): Send => async (method, url, payload, extra = {}) => {
    role = who;
    sent += 1;
    if (options.differingAfter !== undefined && sent > options.differingAfter) record({});
    const headers = { host: HOST, 'idempotency-key': `key-${String(sent).padStart(16, '0')}`, ...extra };
    if (options.cancelling !== undefined && sent > options.cancelling.after) return overConnection(method, url, headers, payload === undefined ? '' : JSON.stringify(payload));
    const response = await result.app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
    return { status: response.statusCode, body: response.body };
  };
  return { app: result.app, as, executor, lines, unanswered: world.unanswered };
}

/** What one person is answered on an application of their own, so that no count of one question reaches the next. */
async function answered(who: Role, ask: Ask, options: Starting = {}) {
  const started = await application(options);
  const reply = await ask(started.as(who));
  await started.app.close();
  return { ...reply, statements: started.executor.calls, lines: started.lines, unanswered: [...started.unanswered] };
}

const DIFFERS = [
  [/tr-[0-9a-f-]{36}/g, 'TRACE'],
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID'],
  [/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'TIME'],
  [/\d{8}T\d{6}Z/g, 'STAMP'],
  [/"(elapsedMs|waitedMs)":\d+/g, '"$1":0'],
  [/"(nextCursor|exactNextCursor|cursor|approvalToken|summaryToken|access|basis)":"[^"]*"/g, '"$1":"X"'],
] as const;

/** An answer without what differs between any two requests: identifiers, times and the signed text of cursors and approvals. */
const comparable = ({ status, body }: Reply): Reply => ({ status, body: DIFFERS.reduce((text, [pattern, stands]) => text.replace(pattern, stands), body) });

const ref = (entityType: string, stableId: string) => ({ entityType, stableId });
const element = (entityType: string, stableId: string) => ({ sourceId: 'demo', entityType, stableId });
const P1 = ref('person', 'p1');
const stored = (type: string, to: string, stableId: string) => ({ sourceId: 'demo', type, from: 'person', to, stableId });
const aggregate = (type: string, to: ReturnType<typeof element>) => ({ sourceId: 'demo', aggregate: { type, from: element('person', 'p1'), to } });
const derived = (ruleId: string) => ({ sourceId: 'demo', derived: { ruleId, from: element('person', 'p1'), to: element('person', 'p2') } });
const steps = (relationship: string, arrivesAt: string) => ({ anchorType: 'person', steps: [{ relationshipTypes: [relationship], direction: 'out', arrivesAt }] });

const post = (url: string, payload: object): Ask => (send) => send('POST', url, payload);
const get = (url: string): Ask => (send) => send('GET', url);
const source = (url: string, payload: object): Ask => post(url, { sourceId: 'demo', ...payload });
const entity = (entityType: string, stableId: string): Ask => get(`/v1/entities/demo/${entityType}/${stableId}`);
const edge = (of: Parameters<typeof edgeRefSegmentOf>[0]): Ask => get(`/v1/edges/${edgeRefSegmentOf(of)}`);
const link = (of: Parameters<typeof sourceLinkSegmentOf>[0], record?: string): Ask => get(`/v1/source-links/${sourceLinkSegmentOf(of)}${record === undefined ? '' : `?record=${record}`}`);
const paths = (to: ReturnType<typeof ref>, relTypes: readonly string[]): Ask => source('/v1/graph/paths', { from: P1, to, relTypes, maxHops: 2, limit: 2 });
const expand = (over: object): Ask => source('/v1/graph/expand', { ref: P1, neighborTypes: ['item'], ...over });
const patternRun = (definition: object, anchor = P1): Ask => source('/v1/patterns/run', { definition, anchor });

const investigationIdOf = async (send: Send): Promise<string> => {
  const reply = await send('POST', '/v1/investigations', { sourceId: 'demo', entity: element('person', 'p1') });
  return z.object({ investigation: z.object({ id: z.string() }) }).parse(JSON.parse(reply.body)).investigation.id;
};
const patternIdOf = async (send: Send, name: string, definition: object): Promise<string> => {
  const reply = await send('POST', '/v1/patterns', { sourceId: 'demo', kind: 'definition', name, definition, anchor: P1 });
  return z.object({ id: z.string() }).parse(JSON.parse(reply.body)).id;
};
const exported = (stableId: string): Ask => async (send) => send('POST', `/v1/investigations/${await investigationIdOf(send)}/exports`, { kind: 'view', format: 'json', entities: [element('person', 'p1'), element('item', stableId)], edges: [] });
const prepared = (destinationId: string, entityType: string, stableId: string): Ask => async (send) => send('POST', '/v1/lookup/prepare', { investigationId: await investigationIdOf(send), destinationId, ref: ref(entityType, stableId) });
const fromItem = { anchorType: 'item', steps: [{ relationshipTypes: ['OWNS'], direction: 'in', arrivesAt: 'person' }] };
const changed = (definition: object): Ask => async (send) => send('PUT', `/v1/patterns/${await patternIdOf(send, 'Mine', steps('OWNS', 'item'))}`, { expectedVersion: 1, definition });

interface Shown {
  readonly route: string;
  readonly name: string;
  readonly ask: Ask;
  /** Asked of the file whose pages hold two. */
  readonly paged?: true;
  /** The requests the question makes before the one it is about. */
  readonly setUp?: number;
  /** Saves before it reads, which a viewer may not. */
  readonly saves?: true;
}

/** Reads and listings that name nothing hidden in the request, and whose answer holds it for a person nothing is hidden from. */
const SHOWN: readonly Shown[] = [
  { route: 'GET /v1/sources', name: 'the source list', ask: get('/v1/sources') },
  { route: 'GET /v1/sources/:id/profile', name: 'the source profile', ask: get('/v1/sources/demo/profile') },
  { route: 'POST /v1/sources/:id/test', name: 'the source test', ask: (send) => send('POST', '/v1/sources/demo/test') },
  { route: 'GET /v1/templates', name: 'the template catalog', ask: get('/v1/templates?sourceId=demo') },
  { route: 'GET /v1/lookup/destinations', name: 'the lookup destinations', ask: get('/v1/lookup/destinations?sourceId=demo') },
  { route: 'POST /v1/search/entities', name: 'a search', ask: source('/v1/search/entities', { text: 'needle' }) },
  { route: 'POST /v1/search/entities', name: 'a search as the person types', ask: source('/v1/search/entities', { text: 'needle', typeahead: true }) },
  {
    route: 'POST /v1/search/entities/more',
    name: 'the next page of a search',
    paged: true,
    setUp: 1,
    ask: async (send) => {
      const first = await send('POST', '/v1/search/entities', { sourceId: 'demo', text: 'needle' });
      const { exactNextCursor } = z.object({ exactNextCursor: z.string() }).parse(JSON.parse(first.body));
      return send('POST', '/v1/search/entities/more', { sourceId: 'demo', text: 'needle', group: 'exact', cursor: exactNextCursor });
    },
  },
  { route: 'POST /v1/graph/preview-expansion', name: 'a degree preview', ask: source('/v1/graph/preview-expansion', { ref: P1 }) },
  { route: 'POST /v1/graph/expand', name: 'an expansion', ask: expand({ neighborTypes: ['item'] }) },
  { route: 'POST /v1/graph/derived-neighbors', name: 'derived neighbors', ask: source('/v1/graph/derived-neighbors', { ref: P1 }) },
  { route: 'GET /v1/edges/:ref', name: 'a derived relationship with a support through a hidden entity', ask: edge(derived('through-item')) },
  { route: 'POST /v1/graph/paths', name: 'shortest paths', ask: paths(ref('person', 'p2'), ['OWNS']) },
  { route: 'POST /v1/templates/:id/run', name: 'a template run', ask: source('/v1/templates/shared-items/run', { params: { ref: P1 } }) },
  { route: 'POST /v1/templates/:id/run', name: 'a run of linked entities', ask: source('/v1/templates/owned-items/run', { params: { ref: P1 } }) },
  { route: 'POST /v1/graph/expand', name: 'a filtered expansion and its count', ask: expand({ filters: [{ on: 'neighbor', property: 'name', op: 'eq', value: { kind: 'text', value: 'needle' } }] }) },
  { route: 'POST /v1/patterns/run', name: 'a pattern run', ask: patternRun(steps('OWNS', 'item')) },
  {
    route: 'POST /v1/patterns/:id/run',
    name: 'a run of a saved pattern',
    saves: true,
    ask: async (send) => send('POST', `/v1/patterns/${await patternIdOf(send, 'Owned', steps('OWNS', 'item'))}/run`, {}),
  },
];

interface Named {
  readonly route: string;
  readonly name: string;
  readonly named: Ask;
  /** The same request with a name no mapping declares, or an ID the source does not hold, in place of the hidden one. */
  readonly unknown: Ask;
  /** The words of the named request that stand for those of the other where an answer repeats its request. */
  readonly same?: readonly (readonly [string, string])[];
}

const vaultAsUnheard = [['v-secret', 'v-none'], ['vault', 'unheard']] as const;
const itemAsNone = [['i-secret', 'i-none']] as const;

const NAMED: readonly Named[] = [
  { route: 'GET /v1/entities/:sourceId/:entityType/:stableId', name: 'an entity of a hidden type', named: entity('vault', 'v-secret'), unknown: entity('unheard', 'v-secret') },
  { route: 'GET /v1/entities/:sourceId/:entityType/:stableId', name: 'a hidden entity of a visible type', named: entity('item', 'i-secret'), unknown: entity('item', 'i-none') },
  { route: 'POST /v1/entities/lookup', name: 'a lookup of a hidden type', named: source('/v1/entities/lookup', { ref: ref('vault', 'v-secret') }), unknown: source('/v1/entities/lookup', { ref: ref('unheard', 'v-secret') }) },
  { route: 'POST /v1/entities/lookup', name: 'a lookup of a hidden entity', named: source('/v1/entities/lookup', { ref: ref('item', 'i-secret') }), unknown: source('/v1/entities/lookup', { ref: ref('item', 'i-none') }) },
  { route: 'POST /v1/graph/preview-expansion', name: 'a degree preview of a hidden type', named: source('/v1/graph/preview-expansion', { ref: ref('vault', 'v-secret') }), unknown: source('/v1/graph/preview-expansion', { ref: ref('unheard', 'v-secret') }) },
  { route: 'POST /v1/graph/preview-expansion', name: 'a degree preview of a hidden entity', named: source('/v1/graph/preview-expansion', { ref: ref('item', 'i-secret') }), unknown: source('/v1/graph/preview-expansion', { ref: ref('item', 'i-none') }) },
  { route: 'POST /v1/graph/expand', name: 'an expansion to a hidden type', named: expand({ neighborTypes: ['vault'] }), unknown: expand({ neighborTypes: ['unheard'] }) },
  { route: 'POST /v1/graph/expand', name: 'an expansion along a hidden relationship type', named: expand({ neighborTypes: ['person'], relTypes: ['KNOWS'] }), unknown: expand({ neighborTypes: ['person'], relTypes: ['UNHEARD'] }) },
  { route: 'POST /v1/graph/expand', name: 'an expansion of a hidden entity', named: expand({ ref: ref('item', 'i-secret'), neighborTypes: ['person'] }), unknown: expand({ ref: ref('item', 'i-none'), neighborTypes: ['person'] }), same: itemAsNone },
  { route: 'POST /v1/graph/derived-neighbors', name: 'derived neighbors of a hidden type', named: source('/v1/graph/derived-neighbors', { ref: ref('vault', 'v-secret') }), unknown: source('/v1/graph/derived-neighbors', { ref: ref('unheard', 'v-secret') }) },
  { route: 'POST /v1/graph/paths', name: 'paths to a hidden type', named: paths(ref('vault', 'v-secret'), ['OWNS']), unknown: paths(ref('unheard', 'v-secret'), ['OWNS']) },
  { route: 'POST /v1/graph/paths', name: 'paths along a hidden relationship type', named: paths(ref('person', 'p2'), ['KNOWS']), unknown: paths(ref('person', 'p2'), ['UNHEARD']) },
  { route: 'POST /v1/graph/paths', name: 'paths to a hidden entity', named: paths(ref('item', 'i-secret'), ['OWNS']), unknown: paths(ref('item', 'i-none'), ['OWNS']) },
  { route: 'POST /v1/templates/:id/run', name: 'a template that reaches a hidden type', named: source('/v1/templates/own-vault/run', { params: { ref: P1 } }), unknown: source('/v1/templates/unheard/run', { params: { ref: P1 } }) },
  { route: 'POST /v1/templates/:id/run', name: 'a template along a hidden relationship type', named: source('/v1/templates/known-people/run', { params: { ref: P1 } }), unknown: source('/v1/templates/unheard/run', { params: { ref: P1 } }) },
  { route: 'POST /v1/patterns/run', name: 'a pattern that arrives at a hidden type', named: patternRun(steps('OWNS', 'vault')), unknown: patternRun(steps('OWNS', 'unheard')) },
  { route: 'POST /v1/patterns/run', name: 'a pattern along a hidden relationship type', named: patternRun(steps('KNOWS', 'person')), unknown: patternRun(steps('UNHEARD', 'person')) },
  { route: 'POST /v1/patterns/run', name: 'a pattern from a hidden entity', named: patternRun(fromItem, ref('item', 'i-secret')), unknown: patternRun(fromItem, ref('item', 'i-none')), same: itemAsNone },
  { route: 'POST /v1/patterns/validate', name: 'the check of a pattern that arrives at a hidden type', named: source('/v1/patterns/validate', { definition: steps('OWNS', 'vault') }), unknown: source('/v1/patterns/validate', { definition: steps('OWNS', 'unheard') }) },
  { route: 'POST /v1/patterns/preview', name: 'the preview of a pattern that arrives at a hidden type', named: source('/v1/patterns/preview', { definition: steps('OWNS', 'vault') }), unknown: source('/v1/patterns/preview', { definition: steps('OWNS', 'unheard') }) },
  { route: 'POST /v1/patterns', name: 'the save of a pattern that arrives at a hidden type', named: source('/v1/patterns', { kind: 'definition', name: 'Held', definition: steps('OWNS', 'vault') }), unknown: source('/v1/patterns', { kind: 'definition', name: 'Held', definition: steps('OWNS', 'unheard') }) },
  { route: 'PUT /v1/patterns/:id', name: 'a change of a pattern to arrive at a hidden type', named: changed(steps('OWNS', 'vault')), unknown: changed(steps('OWNS', 'unheard')) },
  { route: 'POST /v1/graph/read-refs', name: 'a read by the reference of a hidden entity', named: source('/v1/graph/read-refs', { entities: [element('item', 'i-secret')], edges: [] }), unknown: source('/v1/graph/read-refs', { entities: [element('item', 'i-none')], edges: [] }), same: itemAsNone },
  { route: 'POST /v1/graph/read-refs', name: 'a read by the reference of a hidden type', named: source('/v1/graph/read-refs', { entities: [element('vault', 'v-secret')], edges: [] }), unknown: source('/v1/graph/read-refs', { entities: [element('unheard', 'v-none')], edges: [] }), same: vaultAsUnheard },
  { route: 'POST /v1/graph/read-refs', name: 'a read by reference of a hidden relationship', named: source('/v1/graph/read-refs', { entities: [], edges: [stored('KNOWS', 'person', 'k-secret')] }), unknown: source('/v1/graph/read-refs', { entities: [], edges: [stored('UNHEARD', 'person', 'k-none')] }), same: [['k-secret', 'k-none'], ['KNOWS', 'UNHEARD']] },
  { route: 'POST /v1/graph/coverage', name: 'the coverage of a hidden type', named: source('/v1/graph/coverage', { entities: [{ ref: element('vault', 'v-secret'), loadedRelationships: 0, loadedQuality: 'exact' }] }), unknown: source('/v1/graph/coverage', { entities: [{ ref: element('unheard', 'v-secret'), loadedRelationships: 0, loadedQuality: 'exact' }] }) },
  { route: 'GET /v1/edges/:ref', name: 'a relationship of a hidden type', named: edge(stored('KNOWS', 'person', 'k-secret')), unknown: edge(stored('UNHEARD', 'person', 'k-secret')) },
  { route: 'GET /v1/edges/:ref', name: 'a relationship to a hidden entity', named: edge(stored('OWNS', 'item', 'o-secret')), unknown: edge(stored('OWNS', 'item', 'o-none')) },
  { route: 'GET /v1/edges/:ref', name: 'an aggregate that ends at a hidden type', named: edge(aggregate('OWNS', element('vault', 'v-secret'))), unknown: edge(aggregate('OWNS', element('unheard', 'v-secret'))) },
  { route: 'GET /v1/edges/:ref', name: 'an aggregate that ends at a hidden entity', named: edge(aggregate('SAW', element('item', 'i-secret'))), unknown: edge(aggregate('SAW', element('item', 'i-none'))) },
  { route: 'POST /v1/graph/read-refs', name: 'a read by reference of a relationship to a hidden entity', named: source('/v1/graph/read-refs', { entities: [], edges: [stored('OWNS', 'item', 'o-secret')] }), unknown: source('/v1/graph/read-refs', { entities: [], edges: [stored('OWNS', 'item', 'o-none')] }), same: [['o-secret', 'o-none']] },
  { route: 'GET /v1/edges/:ref', name: 'a derived rule that passes through a hidden type', named: edge(derived('through-vault')), unknown: edge(derived('unheard')) },
  { route: 'GET /v1/source-links/:ref', name: 'the record link of a hidden type', named: link({ form: 'entity', ref: element('vault', 'v-secret') }), unknown: link({ form: 'entity', ref: element('unheard', 'v-secret') }) },
  { route: 'GET /v1/source-links/:ref', name: 'the record link of a hidden entity', named: link({ form: 'entity', ref: element('item', 'i-secret') }), unknown: link({ form: 'entity', ref: element('item', 'i-none') }) },
  { route: 'GET /v1/source-links/:ref', name: 'the record link of a hidden relationship type', named: link({ form: 'stored', ref: stored('KNOWS', 'person', 'k-secret') }, 'needle'), unknown: link({ form: 'stored', ref: stored('UNHEARD', 'person', 'k-secret') }, 'needle') },
  { route: 'POST /v1/investigations', name: 'an investigation that starts at a hidden type', named: source('/v1/investigations', { entity: element('vault', 'v-secret') }), unknown: source('/v1/investigations', { entity: element('unheard', 'v-secret') }) },
  { route: 'POST /v1/investigations', name: 'an investigation that starts at a hidden entity', named: source('/v1/investigations', { entity: element('item', 'i-secret') }), unknown: source('/v1/investigations', { entity: element('item', 'i-none') }) },
  { route: 'POST /v1/investigations/:id/exports', name: 'an export that holds a hidden entity', named: exported('i-secret'), unknown: exported('i-none'), same: itemAsNone },
  { route: 'POST /v1/lookup/prepare', name: 'a lookup of a hidden type', named: prepared('vaults', 'vault', 'v-secret'), unknown: prepared('vaults', 'unheard', 'v-secret') },
  { route: 'POST /v1/lookup/prepare', name: 'a lookup of a hidden entity', named: prepared('people', 'item', 'i-secret'), unknown: prepared('people', 'item', 'i-none') },
];

/** The registered routes that have no case, and why none is needed. */
const NO_CASE: Readonly<Record<string, string>> = {
  'GET /healthz': 'liveness: reads no source and names no type',
  'GET /readyz': 'readiness: reads no source and names no type',
  'GET /v1/auth/sign-in': 'the facts of the sign-in page: reads no source',
  'POST /v1/auth/logout': 'sign-in: reads no source',
  'POST /v1/auth/local/links/redeem': 'sign-in: reads no source',
  'POST /v1/auth/local/login': 'sign-in: reads no source',
  'POST /v1/auth/local/mfa': 'sign-in: reads no source',
  'POST /v1/me/password': 'sign-in: reads no source',
  'POST /v1/auth/links/verify': 'sign-in: reads no source',
  'GET /v1/admin/sources': 'only an Administrator is answered, so the rule of this file hides nothing from whoever asks: its counts under a rule on the Administrator role are proved below',
  'GET /v1/admin/overview': 'counts of accounts: reads no source and holds no type name',
  'GET /v1/admin/teams': 'team names and counts: reads no source and holds no type name',
  'GET /v1/admin/teams/:id/members': 'the people of a team: reads no source and holds no type name',
  'POST /v1/admin/teams': 'changes a team: reads no source and holds no type name',
  'PUT /v1/admin/teams/:id': 'changes a team: reads no source and holds no type name',
  'DELETE /v1/admin/teams/:id': 'changes a team: reads no source and holds no type name',
  'POST /v1/admin/teams/:id/members': 'changes the members of a team: reads no source and holds no type name',
  'DELETE /v1/admin/teams/:id/members/:userId': 'changes the members of a team: reads no source and holds no type name',
  'GET /v1/admin/users': 'accounts and the names of sources: reads no source and holds no type name',
  'GET /v1/admin/invites': 'invites: holds no type name',
  'DELETE /v1/admin/invites/:id': 'answers no body: holds no type name',
  'POST /v1/admin/audit/exports': 'only an Administrator is answered and no source is read: the file holds what the audit log shows, proved under GET /v1/admin/audit',
  'GET /v1/admin/audit': 'only an Administrator is answered and no source is read; what a rule on that role hides there is proved below',
  'GET /v1/admin/users/:id/grants': 'source ids and aliases with what a person holds: reads no source and holds no type name',
  'PUT /v1/admin/users/:id/grants': 'changes grants and answers a version: holds no type name',
  'PUT /v1/admin/users/:id/role': 'changes a role and answers a version: holds no type name',
  'POST /v1/admin/users/:id/reset-password': 'answers a link and its end: holds no type name',
  'POST /v1/admin/users/:id/reset-mfa': 'answers a link and its end: holds no type name',
  'POST /v1/admin/users/:id/disable': 'disables an account and answers a version: holds no type name',
  'POST /v1/admin/users/:id/enable': 'enables an account and answers a version: holds no type name',
  'POST /v1/admin/users/:id/transfer-investigations': 'moves investigations between accounts and answers a version: holds no type name',
  'POST /v1/admin/users': 'answers an invite and its link: holds no type name',
  'GET /v1/me': 'the person, their capabilities and source IDs: holds no type name',
  'GET /v1/admin/ai-data': 'the model and destinations of the AI features: hold no type name',
  'POST /v1/admin/ai-data/connection-test': 'how the configured models answered: holds no type name',
  'GET /v1/admin/settings': 'the feature switches of the console: hold no type name',
  'GET /v1/admin/policies/limits': 'the limits of a source, their versions and the names of the accounts that saved them: hold no type name',
  'PUT /v1/admin/policies/limits': 'the version of a source’s limits after a save: holds no type name',
  'PUT /v1/admin/settings/:key': 'a feature switch of the console: holds no type name',
  'GET /v1/me/preferences': 'display preferences: hold no type name',
  'PUT /v1/me/preferences': 'display preferences: hold no type name',
  'GET /v1/ai/status': 'whether AI is configured: reads no source',
  'GET /v1/watchlists': 'the version and size of each approved list: of no source and no type',
  'GET /v1/evidence-packs/status': 'whether packs can be made: reads no source',
  'POST /v1/investigations/:id/evidence-packs': 'the evidence extension is not part of this composition, so nothing is captured',
  'GET /v1/evidence-packs': 'this composition keeps no packs; a pack made before a rule belongs to adding a rule to a deployment (stored work made before the rule)',
  'GET /v1/investigations/:id/evidence-packs': 'this composition keeps no packs; a pack made before a rule belongs to adding a rule to a deployment (stored work made before the rule)',
  'GET /v1/evidence-packs/:id': 'this composition keeps no packs; a pack made before a rule belongs to adding a rule to a deployment (stored work made before the rule)',
  'GET /v1/evidence-packs/:id/download': 'this composition keeps no packs; a pack made before a rule belongs to adding a rule to a deployment (stored work made before the rule)',
  'POST /v1/assistant/turns': 'AI features are not part of this composition',
  'GET /v1/assistant/investigations/:id/thread': 'AI features are not part of this composition; a thread kept before a rule belongs to adding a rule to a deployment (stored work made before the rule)',
  'POST /v1/assistant/investigations/:id/thread/clear': 'AI features are not part of this composition',
  'POST /v1/lookup/send': 'sends only what an approval of prepare holds, and prepare has its cases; an approval given before a rule belongs to adding a rule to a deployment (stored work made before the rule)',
  'POST /v1/lookup/deny': 'records that an approval was not used: reads no source',
  'GET /v1/investigations/:id/views': 'lists the views of one investigation by the names and notes their authors typed: holds nothing of the source',
  'GET /v1/exports/:id': 'answers with the state, format, name and size of a file, and nothing that is in it',
  'GET /v1/investigations/:id/oversight': 'an Administrator’s open of another person’s investigation: the saved work here is the reader’s own, and what the open hands out under a restriction is proved in investigations/oversight-hidden-types.test.ts',
  'DELETE /v1/investigations/:id': 'answers with the identifier, version and dates of what was deleted, and nothing saved in it',
  'DELETE /v1/patterns/:id': 'answers with the identifier, version and dates of what was deleted, and nothing saved in it',
  'POST /v1/investigations/:id/views': 'answers with the name, notes and title the request typed, identifiers, versions and times: nothing the view holds',
  'PUT /v1/investigations/:id/views/:viewId': 'answers with the name and notes of the view, which its author typed, who saved it and when: nothing the view holds',
  'POST /v1/investigations/:id/views/:viewId/delete': 'answers with identifiers, versions, dates and how many views are left: nothing the view held',
};

/** The routes whose cases are over work saved before the rule, besides the ones of `OVER_SAVED`. */
const SAVED_WORK = ['GET /v1/investigations', 'GET /v1/investigations/:id', 'GET /v1/patterns', 'GET /v1/views', 'PUT /v1/investigations/:id/draft'];

const created = z.object({ id: z.string() });
const ifMatch = (version: number): Readonly<Record<string, string>> => ({ 'if-match': `"${String(version)}"` });

/** The work one person saved on the file without the rule: an investigation that starts at a vault, with a view and a file of it, and patterns through what the rule hides; and a pattern another person offers. */
async function savedBefore(who: Role) {
  const shared = database();
  const before = await application({ rules: plain, database: shared });
  const send = before.as(who);
  const save = (name: string, over: object) => ({ sourceId: 'demo', name, ...over });
  const answeredAs = async <Shape>(shape: z.ZodType<Shape>, reply: Promise<Reply>): Promise<Shape> => {
    const { status, body } = await reply;
    expect(status, body).toBeLessThan(300);
    return shape.parse(JSON.parse(body));
  };

  const { investigation } = await answeredAs(z.object({ investigation: z.object({ id: z.string(), version: z.number() }), draft: z.object({ version: z.number() }) }), send('POST', '/v1/investigations', { sourceId: 'demo', entity: element('vault', 'v-secret') }));
  const { view, draft } = await answeredAs(z.object({ view: created, draft: z.object({ version: z.number() }) }), send('POST', `/v1/investigations/${investigation.id}/views`, { name: 'Mine so far', notes: null }, ifMatch(1)));
  const file = await answeredAs(created, send('POST', `/v1/investigations/${investigation.id}/exports`, { kind: 'view', format: 'json', entities: [element('vault', 'v-secret')], edges: [] }));
  const pattern = await answeredAs(created, send('POST', '/v1/patterns', save('First', { kind: 'definition', definition: steps('OWNS', 'vault'), anchor: P1 })));
  await answeredAs(created, send('POST', '/v1/patterns', save('Second', { kind: 'definition', definition: steps('KNOWS', 'person'), anchor: P1 })));
  await answeredAs(created, send('POST', '/v1/patterns', save('Third', { kind: 'preset-run', presetId: 'own-vault', params: {} })));
  const other = before.as('administrator');
  const offered = await answeredAs(created, other('POST', '/v1/patterns', save('Offered', { kind: 'definition', definition: steps('OWNS', 'vault') })));
  await answeredAs(created, other('PUT', `/v1/patterns/${offered.id}`, { expectedVersion: 1, visibility: 'shared' }));
  await before.app.close();
  return { shared, investigation, draftVersion: draft.version, viewId: view.id, exportId: file.id, patternId: pattern.id, offeredId: offered.id };
}

type Made = Awaited<ReturnType<typeof savedBefore>>;
type OnSaved = (send: Send, made: Made) => Promise<Reply>;

/** The same person's answer once the rule is there. */
async function onceRuled(who: Role, ask: OnSaved) {
  const made = await savedBefore(who);
  const after = await application({ database: made.shared });
  const reply = await ask(after.as(who), made);
  await after.app.close();
  return { ...reply, made };
}

const removed = async (send: Send, { investigation }: Made): Promise<void> => {
  const reply = await send('DELETE', `/v1/investigations/${investigation.id}`, undefined, ifMatch(investigation.version));
  expect(reply.status, reply.body).toBe(200);
};
const NO_SUCH_ID = '0192f000-0000-7000-8000-00000000dead';

interface Changed {
  readonly route: string;
  readonly name: string;
  readonly ask: OnSaved;
  /** The status of the restricted person's answer. */
  readonly status: number;
  /** The same request with an ID nothing is saved under, which a refusal must equal. */
  readonly unknown?: OnSaved;
}

/** Requests over work saved before the rule whose answer holds what was saved. */
const OVER_SAVED: readonly Changed[] = [
  { route: 'PUT /v1/investigations/:id', name: 'the rename of an investigation', status: 200, ask: (send, { investigation }) => send('PUT', `/v1/investigations/${investigation.id}`, { title: 'Renamed', expectedVersion: investigation.version }) },
  { route: 'POST /v1/investigations/:id/status', name: 'the close of an investigation', status: 200, ask: (send, { investigation }) => send('POST', `/v1/investigations/${investigation.id}/status`, { status: 'closed', expectedVersion: investigation.version }) },
  { route: 'GET /v1/investigations', name: 'the list of deleted investigations', status: 200, ask: async (send, made) => (await removed(send, made), send('GET', '/v1/investigations?deleted=true')) },
  { route: 'POST /v1/investigations/:id/restore', name: 'the restore of a deleted investigation', status: 200, ask: async (send, made) => (await removed(send, made), send('POST', `/v1/investigations/${made.investigation.id}/restore`, { expectedVersion: made.investigation.version + 1 })) },
  { route: 'POST /v1/investigations/:id/views/:viewId/restore', name: 'the restore of a view', status: 200, ask: (send, { investigation, viewId, draftVersion }) => send('POST', `/v1/investigations/${investigation.id}/views/${viewId}/restore`, undefined, ifMatch(draftVersion)) },
  { route: 'POST /v1/patterns/:id/copy', name: 'the copy of a pattern', status: 404, ask: (send, { patternId }) => send('POST', `/v1/patterns/${patternId}/copy`), unknown: (send) => send('POST', `/v1/patterns/${NO_SUCH_ID}/copy`) },
  { route: 'POST /v1/patterns/:id/copy', name: 'the copy of a pattern another person offers', status: 404, ask: (send, { offeredId }) => send('POST', `/v1/patterns/${offeredId}/copy`), unknown: (send) => send('POST', `/v1/patterns/${NO_SUCH_ID}/copy`) },
  { route: 'PUT /v1/patterns/:id', name: 'the rename of a pattern', status: 404, ask: (send, { patternId }) => send('PUT', `/v1/patterns/${patternId}`, { expectedVersion: 1, name: 'Renamed' }) },
  { route: 'POST /v1/patterns/:id/run', name: 'the run of a saved pattern', status: 200, ask: (send, { patternId }) => send('POST', `/v1/patterns/${patternId}/run`, {}) },
  { route: 'GET /v1/exports/:id/download', name: 'the download of a file', status: 403, ask: (send, { exportId }) => send('GET', `/v1/exports/${exportId}/download`) },
];

describe('the routes of the application', () => {
  it('has a case for every registered route, or says why it needs none', async () => {
    const started = await application();
    const registered = [...new Set(registeredRoutesOf(started.app).filter(({ method }) => method !== 'HEAD').map(({ method, url }) => `${method} ${url}`))];
    await started.app.close();
    const cased = new Set([...SHOWN.map(({ route }) => route), ...NAMED.map(({ route }) => route), ...OVER_SAVED.map(({ route }) => route), ...SAVED_WORK]);
    expect(registered.filter((route) => !cased.has(route) && NO_CASE[route] === undefined)).toEqual([]);
    expect([...cased, ...Object.keys(NO_CASE)].filter((route) => !registered.includes(route))).toEqual([]);
    expect([...cased].filter((route) => NO_CASE[route] !== undefined)).toEqual([]);
  });
});

describe('a request of a restricted person that names a hidden type or element', () => {
  it.each(NAMED)('answers $name as one that does not exist', async ({ named, unknown, same = [] }) => {
    const [asked, missing] = [await answered('investigator', named), await answered('investigator', unknown)];
    const renamed = comparable({ status: asked.status, body: same.reduce((text, [from, to]) => text.replaceAll(from, to), asked.body) });
    expect(renamed).toEqual(comparable(missing));
    // the person nothing is hidden from is answered about it
    const free = await answered('administrator', named);
    expect(free.status, free.body).toBeLessThan(400);
    expect(comparable(free)).not.toEqual(comparable(asked));
    expect([asked.unanswered, free.unanswered]).toEqual([[], []]);
  });
});

describe('a read or a listing of a restricted person', () => {
  it.each(SHOWN)('holds nothing hidden in $name', async ({ ask, paged: small }) => {
    const options = small === undefined ? {} : { rules: paged };
    const [restricted, free] = [await answered('investigator', ask, options), await answered('administrator', ask, options)];
    expect([restricted.status, free.status], `${restricted.body}\n${free.body}`).toEqual([200, 200]);
    expect(restricted.body).not.toMatch(HIDDEN);
    expect(free.body).toMatch(HIDDEN);
    expect([restricted.unanswered, free.unanswered]).toEqual([[], []]);
  });
});

/** The reads of the register a person asks for that no question above sends for a restricted person, and why. */
const NOT_SENT: Readonly<Record<string, string>> = {
  'file-query': 'the file configures no query of its own',
  'degree-preview-cheap': 'never sent for a person something is hidden from',
  'aggregate-summary': 'follows the sample of an aggregate, which finds no member where one end is hidden',
  'aggregate-presence': 'checks items of saved work, which is not asked for here',
};

describe('the register of every read of the gate', () => {
  it('names this suite on the rows of the reads the restricted person’s questions send, and on no other', async () => {
    const sent = new Set<string>();
    const questions = [...SHOWN.map(({ ask, paged: small }) => ({ ask, rules: small === undefined ? ruled : paged })), ...NAMED.map(({ named }) => ({ ask: named, rules: ruled }))];
    for (const { ask, rules } of questions) for (const call of (await answered('investigator', ask, { rules })).statements) sent.add(call.templateId);
    const asked = Object.entries(HIDDEN_READ_REGISTER).filter(([, row]) => row.kind !== 'system');
    const named = asked.filter(([, row]) => row.answer?.some((proof) => proof.file === RULE_FILE_SUITE) === true).map(([id]) => id);
    expect(named.filter((id) => !sent.has(id))).toEqual([]);
    expect(asked.map(([id]) => id).filter((id) => !named.includes(id))).toEqual(Object.keys(NOT_SENT));
    expect(Object.keys(NOT_SENT).filter((id) => sent.has(id))).toEqual([]);
  }, 60_000);
});

describe('the Administrator’s table of sources under a rule on the Administrator role', () => {
  const counted = z.object({ items: z.tuple([z.object({ mappingSummary: z.object({ entityTypes: z.number(), relationshipTypes: z.number(), derivedRules: z.number(), keyedEntityTypes: z.number().optional() }) })]) });
  const summaryOf = (body: string) => counted.parse(JSON.parse(body)).items[0].mappingSummary;

  it('counts no type that is hidden from the Administrator, as their source list counts none', async () => {
    // a keyed type that stays visible and one that the rule hides, by the label it shares, so the count of keyed types is compared too
    const entities = RULED_SOURCE['entities'];
    const members = (Array.isArray(entities) ? entities : []).map((entity: Readonly<Record<string, unknown>>) => (entity['type'] === 'member' ? { ...entity, pii: ['memberId'] } : entity));
    const keyed = { entities: [...members, { ...SHARING, pii: ['stashId'] }] };
    const file = written('ruled-administrator', { administrator: RULE.investigator }, keyed);
    const openFile = written('open-administrator', undefined, keyed);
    const rules = { file, held: await recorded(file) };
    const openRules = { file: openFile, held: await recorded(openFile) };
    const table = await answered('administrator', get('/v1/admin/sources'), { rules });
    const listed = await answered('administrator', get('/v1/sources'), { rules });
    const open = await answered('administrator', get('/v1/admin/sources'), { rules: openRules });
    expect([table.status, listed.status, open.status], table.body).toEqual([200, 200, 200]);
    expect(summaryOf(table.body)).toEqual(summaryOf(listed.body));
    expect(summaryOf(table.body).entityTypes).toBeLessThan(summaryOf(open.body).entityTypes);
    expect(summaryOf(table.body).relationshipTypes).toBeLessThan(summaryOf(open.body).relationshipTypes);
    expect(summaryOf(table.body).derivedRules).toBeLessThan(summaryOf(open.body).derivedRules);
    expect([summaryOf(table.body).keyedEntityTypes, summaryOf(open.body).keyedEntityTypes]).toEqual([1, 2]);
    // the name of the field that holds the password variable is not a value of the source
    expect(table.body.replace('"secretReference"', '')).not.toMatch(HIDDEN);
  });
});

describe('the Administrator’s audit trail under a rule on the Administrator role', () => {
  const recordedAs = (action: string, over: object) => ({ id: '0192f000-0000-7000-8000-0000000000a1', at: '2026-03-02T10:00:00.000000Z', actorId: '0192f000-0000-7000-8000-0000000000a2', actorName: 'Sam Synthetic', actorRole: 'investigator', action, result: 'success' as const, sourceId: 'demo', resourceType: null, resourceRef: null, resourceName: null, caseRef: null, detail: null, resourceIsLive: false, ...over });
  const events = [recordedAs('sensitive.access', { detail: { sensitiveAccess: { fields: ['vault.secretCode'] } } }), recordedAs('ask.question', { resourceType: 'ask-intent', resourceRef: 'secret-holders' })];

  it('leaves out every name of the mapping, and asks the store for no refused or denied event that could tell of a hidden type', async () => {
    const file = written('ruled-audit', { administrator: RULE.investigator });
    const openFile = written('open-audit', undefined);
    const readUnder = async (rules: Recorded) => {
      const asked: (readonly string[])[] = [];
      const shared = database();
      const store = Object.assign(shared.store, {
        listTrailEvents: (query: { readonly restrictedSourceIds: readonly string[] }) => (asked.push(query.restrictedSourceIds), Promise.resolve(events)),
        listTrailChoices: () => Promise.resolve({ actors: [], actions: [] }),
      });
      const reply = await answered('administrator', get('/v1/admin/audit'), { rules, database: { ...shared, store } });
      expect(reply.status, reply.body).toBe(200);
      return { body: reply.body, asked };
    };
    const ruledRead = await readUnder({ file, held: await recorded(file) });
    const openRead = await readUnder({ file: openFile, held: await recorded(openFile) });
    expect([ruledRead.asked, openRead.asked]).toEqual([[['demo']], [[]]]);
    expect(openRead.body).toMatch(/vault\.secretCode/u);
    expect(openRead.body).toContain('secret-holders');
    expect(ruledRead.body).not.toMatch(HIDDEN);
  });
});

describe('a type that only shares the label of a hidden one', () => {
  const stash = (entityType: string): Ask => entity(entityType, 's1');

  it('is hidden as the named one is, and listed for a person nothing is hidden from', async () => {
    const options = { rules: sharing };
    const [asked, missing] = [await answered('investigator', stash('stash'), options), await answered('investigator', stash('unheard'), options)];
    expect(comparable(asked)).toEqual(comparable(missing));
    const profiles = [await answered('investigator', get('/v1/sources/demo/profile'), options), await answered('administrator', get('/v1/sources/demo/profile'), options)];
    expect(profiles.map(({ status }) => status)).toEqual([200, 200]);
    expect(profiles.map(({ body }) => body.includes('stash'))).toEqual([false, true]);
    expect(asked.statements.filter((call) => call.templateId === 'entity-load')).toEqual([]);
  });
});

describe('the counts of a restricted person', () => {
  const preview = source('/v1/graph/preview-expansion', { ref: P1 });
  const coverage: Ask = async (send) => {
    await preview(send);
    return send('POST', '/v1/graph/coverage', { sourceId: 'demo', entities: [{ ref: element('person', 'p1'), loadedRelationships: 0, loadedQuality: 'exact' }] });
  };

  it('leave the hidden relationships out of the degree preview of an entity', async () => {
    const counted = z.object({ total: z.object({ value: z.number() }) });
    const totalOf = async (who: Role) => counted.parse(JSON.parse((await answered(who, preview)).body)).total.value;
    // a call and an item owned and seen, against also the hidden relationship between people, the hidden item owned and seen and the vault owned and opened
    expect([await totalOf('investigator'), await totalOf('administrator')]).toEqual([3, 8]);
  });

  it('give no number for what is left of an entity on the canvas, which a person with no rule is given', async () => {
    const counted = z.object({ notRetrieved: z.object({ quality: z.string(), value: z.number().optional() }) });
    const leftOf = async (who: Role) => counted.parse(JSON.parse((await answered(who, coverage)).body)).notRetrieved;
    expect([await leftOf('investigator'), await leftOf('administrator')]).toEqual([{ quality: 'unknown' }, { quality: 'exact', value: 8 }]);
  });
});

describe('work saved before the rule', () => {
  /** The names listed for one person, and their investigation as it opens, once the rule is there. */
  async function listedAfter(who: Role) {
    const { shared, investigation } = await savedBefore(who);
    const after = await application({ database: shared });
    const listed = after.as(who);
    const answers = [await listed('GET', '/v1/investigations'), await listed('GET', `/v1/investigations/${investigation.id}`), await listed('GET', '/v1/views'), await listed('GET', '/v1/patterns?sourceId=demo')];
    await after.app.close();
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    return answers.map(({ body }) => body);
  }

  it('is listed and opened for a restricted person with nothing hidden named, and for a person with no rule as it was saved', async () => {
    const [restricted, free] = [await listedAfter('investigator'), await listedAfter('administrator')];
    for (const body of restricted) expect(body).not.toMatch(HIDDEN);
    for (const body of free) expect(body).toMatch(HIDDEN);
    // the view is listed for both, under a title that names its start only for the person with no rule
    expect([restricted[2], free[2]].map((body) => body?.includes('Mine so far'))).toEqual([true, true]);
    expect(restricted.at(-1)).not.toContain('Offered');
    expect(free.at(-1)).toContain('Offered');
  });

  it.each(OVER_SAVED)('answers $name of a restricted person with nothing hidden, where a person with no rule is answered with it', async ({ ask, status, unknown }) => {
    const [restricted, free] = [await onceRuled('investigator', ask), await onceRuled('administrator', ask)];
    expect(restricted.status, restricted.body).toBe(status);
    expect(restricted.body).not.toMatch(HIDDEN);
    expect(free.status, free.body).toBeLessThan(300);
    expect(free.body).toMatch(HIDDEN);
    if (unknown !== undefined) expect(comparable(restricted)).toEqual(comparable(await onceRuled('investigator', unknown)));
  });

  it('answers the draft save of a restricted person with nothing hidden, and keeps what the draft held', async () => {
    const made = await savedBefore('investigator');
    const path = `/v1/investigations/${made.investigation.id}`;
    const opening = z.object({ draft: z.object({ version: z.number(), layout: z.looseObject({}), queryContext: z.looseObject({}), notes: z.string().nullable() }), basis: z.string() });
    const after = await application({ database: made.shared });
    const send = after.as('investigator');
    const { draft, basis } = opening.parse(JSON.parse((await send('GET', path)).body));
    const { version, layout, queryContext } = draft;
    const written = await send('PUT', `${path}/draft`, { layout, queryContext, notes: 'Looked again', basis }, ifMatch(version));
    await after.app.close();
    expect(written.status, written.body).toBe(200);
    expect(written.body).not.toMatch(HIDDEN);

    // the answer holds no document, so what the save was of is read where no rule is
    const again = await application({ rules: plain, database: made.shared });
    const kept = await again.as('investigator')('GET', path);
    await again.app.close();
    expect(kept.body).toContain('Looked again');
    expect(kept.body).toMatch(HIDDEN);
  });
});

/** Without the tags of an answer, which are each person's own, for two people compared. */
const untagged = <T extends Reply>(reply: T): T => ({ ...reply, body: reply.body.replace(/"(allowanceTag|sourceTag)":"[^"]*"/g, '"$1":"X"') });

describe('a role with no rule, and a file with no rule', () => {
  it.each(SHOWN)('answer $name alike, with the same statements and no condition', async ({ ask, paged: small, saves }) => {
    const [withRule, without] = small === undefined ? [ruled, plain] : [paged, pagedPlain];
    const before = await answered('administrator', ask, { rules: without });
    // without a rule the person the rule is for is answered as everyone is
    const unruled = await answered('investigator', ask, { rules: without });
    const free = await answered('administrator', ask, { rules: withRule });
    const others = [[untagged(unruled), untagged(before)], [free, before]];
    if (saves === undefined) others.push([await answered('viewer', ask, { rules: withRule }), await answered('viewer', ask, { rules: without })]);

    expect(sentBy(before.statements).filter((statement) => REFUSAL.test(statement))).toEqual([]);
    for (const [asked, expected] of others) {
      if (asked === undefined || expected === undefined) continue;
      expect(comparable(asked)).toEqual(comparable(expected));
      expect(sentBy(asked.statements)).toEqual(sentBy(expected.statements));
    }
  });
});

/** The questions of `SHOWN` that are answered from the mapping and the checks of the source, with no read of its data. */
const NO_DATA_READ = new Set(['the source list', 'the source profile', 'the source test', 'the template catalog', 'the lookup destinations']);

describe('a restricted person over a source that holds what the rule hides, and over one that holds nothing of it', () => {
  it.each(SHOWN)('is answered $name alike, its counts and pages included', async ({ name, ask, paged: small }) => {
    const rules = small === undefined ? ruled : paged;
    const held = await answered('investigator', ask, { rules });
    const absent = await answered('investigator', ask, { rules, holding: 'nothing hidden' });

    expect(comparable(held)).toEqual(comparable(absent));
    expect(sentBy(held.statements)).toEqual(sentBy(absent.statements));
    // the two sources do differ for a person nothing is hidden from, wherever data is read
    const free = await answered('administrator', ask, { rules });
    const freeOfLess = await answered('administrator', ask, { rules, holding: 'nothing hidden' });
    expect(comparable(free).body === comparable(freeOfLess).body).toBe(NO_DATA_READ.has(name));
  });
});

/** The questions that make another request before the one they are about. */
const AFTER_ANOTHER = new Set(['POST /v1/investigations/:id/exports', 'POST /v1/lookup/prepare', 'PUT /v1/patterns/:id', 'POST /v1/patterns/:id/run', 'POST /v1/search/entities/more']);

describe('the API description and the record of the type rules', () => {
  it('says of each route the record refuses, and of no other asked here, that it can', async () => {
    const asked = [...SHOWN, ...NAMED.map(({ route, name, named }) => ({ route, name, ask: named, paged: undefined }))];
    for (const { route, name, ask, paged: small } of asked) {
      const reply = await answered('investigator', ask, { rules: small === undefined ? ruled : paged, differingAfter: AFTER_ANOTHER.has(route) ? 1 : 0 });

      const refused = reply.status === 503 && reply.body.includes('"reason":"unreachable"');
      // the list of sources keeps the row of a source whose rules differ, and is refused only where the record cannot be read
      expect(documentsRulesRefusal(route), `${name}: ${String(reply.status)}`).toEqual([refused, refused || route === 'GET /v1/sources']);
    }
  }, 60_000);
});

const FAILURES: readonly (readonly [string, (call: ExecuteCall) => Promise<ExecuteOutcome>])[] = [
  ['cannot be reached', () => Promise.resolve({ status: 'unavailable', reason: 'unreachable' })],
  ['times out', () => Promise.resolve({ status: 'timeout' })],
  ['fails with an error that quotes the statement', (call) => Promise.reject(new Error(`the statement failed: ${call.cypher}`))],
];

describe('a source that fails a read of a restricted person', () => {
  it.each(FAILURES)('answers alike whatever it holds, and leaves no hidden name in an answer or a log when it %s', async (_name, fail) => {
    const failed: string[] = [];
    for (const { name, ask, paged: small, setUp = 0 } of SHOWN) {
      let failures = 0;
      const under = (holding: Starting['holding']) =>
        answered('investigator', ask, {
          rules: small === undefined ? ruled : paged,
          ...(holding === undefined ? {} : { holding }),
          failing: { after: setUp, answer: (call) => ((failures += 1), failed.push(call.cypher), fail(call)) },
        });
      const held = await under('everything');
      const failuresOfHeld = failures;
      const absent = await under('nothing hidden');

      const reads = !NO_DATA_READ.has(name);
      expect([failuresOfHeld > 0, failures > failuresOfHeld], name).toEqual([reads, reads]);
      // a search says of one group what failed instead of refusing
      expect(held.status >= 400 || held.body.includes('"failure":'), name).toBe(reads);
      expect(comparable(held), name).toEqual(comparable(absent));
      expect(held.body, name).not.toMatch(HIDDEN);
      expect(held.lines.join(''), name).not.toMatch(HIDDEN);
    }
    // the statements that failed refuse the vault by its label, so a quote of one would have shown it
    expect(failed.join('\n')).toContain('Vault');
  }, 60_000);
});

describe('a read of a restricted person that is cancelled', () => {
  it('is cancelled for each question that reads data, and leaves no hidden name in an answer or a log', async () => {
    const cancelled: string[] = [];
    for (const { name, ask, paged: small, setUp = 0 } of SHOWN) {
      const before = cancelled.length;
      const reply = await answered('investigator', ask, { rules: small === undefined ? ruled : paged, cancelling: { after: setUp, reading: (call) => void cancelled.push(call.cypher) } });

      // a closed connection has no answer
      expect([cancelled.length > before, reply.status === 0], name).toEqual([!NO_DATA_READ.has(name), !NO_DATA_READ.has(name)]);
      expect(reply.lines.filter((line) => line.includes('request.completed')).length, name).toBeGreaterThan(0);
      expect(reply.body, name).not.toMatch(HIDDEN);
      expect(reply.lines.join(''), name).not.toMatch(HIDDEN);
    }
    expect(cancelled.join('\n')).toContain('Vault');
  }, 60_000);
});
