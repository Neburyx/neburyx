import { existsSync, readFileSync, rmSync } from 'node:fs';
import { MASK_FLOOR_HEADER } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { createCursorCodec } from '../gate/cursor/codec.js';
import { createDegreeCache } from '../graph/degree-cache.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, AuditSink, PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { PATHS, UNNAMED_REPLIES } from '../testing/ai-delivery-paths.js';
import { selectiveWriter, startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { memoryAppStore } from '../testing/app-store.js';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { closedSetOf } from '../testing/fuzz-closed-set.js';
import { FUZZ_ENTITIES, FUZZ_SOURCE, FUZZ_TIGHT_SOURCE, FUZZ_TWIN_SOURCE, fuzzMappingOf, respond, startFuzzRig, type FuzzRigOptions } from '../testing/fuzz-rig.js';
import { LOCAL_PRINCIPAL, TEST_CURSOR_KEY } from '../testing/gate.js';
import { NO_DEGREE_VERDICTS } from '../source-test/usability.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { documentedOperations, NO_VALUE, READ_CASES, SENTINEL_PII, SENTINEL_VALUES, sentinelsIn, withSentinels } from '../testing/masking-sweep.js';
import { MASKED_ROUTES } from './floor.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

/**
 * The one cache of the process that holds something about an element is the degree cache (the others hold a person, a source or the operator's own files), so every key and answer it is given
 * is kept as text for the sweep to read.
 */
const degreeCacheSeen = vi.hoisted((): string[] => []);
vi.mock('../graph/degree-cache.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../graph/degree-cache.js')>();
  return { ...real, createDegreeCache: (...given: Parameters<typeof real.createDegreeCache>) => watched(real.createDegreeCache(...given), degreeCacheSeen) };
});

const MAPPING = fuzzMappingOf(FUZZ_ENTITIES.map((entity) => (entity.type === 'widget' ? { ...entity, pii: SENTINEL_PII } : entity)));
const ROLES = createRolePolicy();

/** A person holding a grant for every source and the sensitive-properties grant for none. */
const personOf = (role: 'investigator' | 'viewer'): Principal => ({ ...LOCAL_PRINCIPAL, role, grantsVersion: 1, grants: [FUZZ_SOURCE, FUZZ_TWIN_SOURCE, FUZZ_TIGHT_SOURCE].map((sourceId) => ({ sourceId, viewSensitive: false })) });

/** Every argument and result of every method of a store or coordinator, as text: what is kept, and what it is kept under. */
function watched<T extends object>(target: T, seen: string[]): T {
  const note = (value: unknown): void => {
    seen.push(JSON.stringify(value, (_key, entry: unknown) => (entry instanceof Map ? [...entry] : entry)) ?? '');
  };
  return new Proxy(target, {
    get: (held, name, receiver) => {
      const member: unknown = Reflect.get(held, name, receiver);
      if (typeof member !== 'function') return member;
      return (...given: unknown[]) => {
        note([String(name), given]);
        const result: unknown = Reflect.apply(member, held, given);
        if (result instanceof Promise) return result.then((value: unknown) => (note(value), value));
        note(result);
        return result;
      };
    },
  });
}

interface Answer {
  readonly route: string;
  readonly status: number;
  readonly body: string;
  readonly headers: string;
}

interface Recorded {
  readonly answers: Answer[];
  readonly logs: string[];
  readonly events: AuditEvent[];
  readonly kept: string[];
}

const recording = (): Recorded => ({ answers: [], logs: [], events: [], kept: [] });

/** The list each page cursor in an answer pages. A cursor is signed, not encrypted, and the sweep reads what it holds as it reads any other text of base64. */
const pagedBy = (answers: readonly Answer[]): Set<string> =>
  new Set(answers.flatMap((answer) => [...answer.body.matchAll(/\bv1\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/g)].map(([, payload = '']) => String((JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { t: unknown }).t))));

/** Everything that left the application, and everything it kept, that holds a sentinel. */
function leaksOf(recorded: Recorded): string[] {
  return [
    ...recorded.answers.flatMap((answer, index) => sentinelsIn(`answer ${index} of ${answer.route}`, `${answer.body}\n${answer.headers}`)),
    ...sentinelsIn('the log', recorded.logs.join('')),
    ...sentinelsIn('the audit events', JSON.stringify(recorded.events)),
    ...sentinelsIn('what is kept', recorded.kept.join('\n')),
    ...sentinelsIn('the degree cache', degreeCacheSeen.join('\n')),
  ];
}

type App = Awaited<ReturnType<typeof startFuzzRig>>['app'];

/** The route of the application that answers a request, as `METHOD /v1/path/:parameter`. */
function routeOfRequest(routes: ReturnType<typeof registeredRoutesOf>, options: InjectOptions): string {
  const method = String(options.method ?? 'GET');
  const path = String(options.url).split('?')[0] ?? '';
  const found = routes.find((route) => route.method === method && new RegExp(`^${route.url.replace(/:[A-Za-z]+/g, '[^/]+')}$`).test(path));
  return `${method} ${found?.url ?? path}`;
}

/** The request with `mask` as given, or with none, in the body or in the query as its route takes it. */
function askedWith(routes: ReturnType<typeof registeredRoutesOf>, options: InjectOptions, mask: boolean | undefined): InjectOptions {
  const where = MASKED_ROUTES[routeOfRequest(routes, options)];
  if (where === 'body') return { ...options, payload: JSON.stringify({ ...(JSON.parse(String(options.payload)) as object), mask }) };
  if (where !== 'query') return options;
  const url = new URL(String(options.url), 'http://sweep.invalid');
  if (mask === undefined) url.searchParams.delete('mask');
  else url.searchParams.set('mask', String(mask));
  return { ...options, url: `${url.pathname}${url.search}` };
}

/** Sends every request of the application that takes `mask` with the given one. */
function askingWith(app: App, mask: boolean | undefined): void {
  const inject = app.inject.bind(app) as (options: InjectOptions) => Promise<LightMyRequestResponse>;
  const routes = registeredRoutesOf(app);
  Reflect.set(app, 'inject', (options: InjectOptions) => inject(askedWith(routes, options, mask)));
}

/** Records every answer of the application under the route that gave it. */
function watchAnswers(app: App, into: Answer[]): void {
  const inject = app.inject.bind(app) as (options: InjectOptions) => Promise<LightMyRequestResponse>;
  const routes = registeredRoutesOf(app);
  Reflect.set(app, 'inject', async (options: InjectOptions) => {
    const response = await inject(options);
    into.push({ route: routeOfRequest(routes, options), status: response.statusCode, body: response.body, headers: JSON.stringify(response.headers) });
    return response;
  });
}

async function fuzzApp(role: 'investigator' | 'viewer', policy: PolicyProvider) {
  const recorded = recording();
  const sink: AuditSink = { record: (event) => (recorded.events.push(event), Promise.resolve()) };
  const defaults = communitySeams();
  let person = personOf(role);
  const seams: Partial<Seams> = { policy, principals: { resolve: () => Promise.resolve(person) }, coordinator: watched(defaults.coordinator, recorded.kept), audit: sink, readAudit: sink, privilegedAudit: sink };
  const options: FuzzRigOptions = { mapping: MAPPING, seams, degreeVerdicts: NO_DEGREE_VERDICTS, store: watched(memoryAppStore(), recorded.kept), logLines: recorded.logs, respond: async (call) => (call.templateId.startsWith('degree-preview') ? { status: 'rows', rows: [{ c0: 3, c1: 2 }] } : withSentinels(await respond(call))) };
  const rig = await startFuzzRig(options);
  watchAnswers(rig.app, recorded.answers);
  const become = (next: 'investigator' | 'viewer'): void => void (person = personOf(next));
  return { rig, recorded, become };
}

/** The reads of what the application keeps of an investigation that was opened. */
async function sendKeptCases(app: App, answers: readonly Answer[]): Promise<void> {
  const opened = answers.find((answer) => answer.route === 'POST /v1/investigations' && answer.status < 300);
  if (opened === undefined) throw new Error('no investigation was opened');
  const { id } = (JSON.parse(opened.body) as { readonly investigation: { readonly id: string } }).investigation;
  for (const url of ['/v1/investigations', `/v1/investigations/${id}`, `/v1/investigations/${id}/views`, '/v1/views']) await app.inject({ method: 'GET', url });
}

async function sendReadCases(app: App): Promise<void> {
  for (const read of READ_CASES) {
    for (const mask of [undefined, false, true]) {
      if (read.method === 'GET') await app.inject({ method: 'GET', url: mask === undefined ? read.url : `${read.url}?mask=${String(mask)}` });
      else await app.inject({ method: 'POST', url: read.url, payload: JSON.stringify({ ...read.body, ...(mask === undefined ? {} : { mask }) }), headers: { 'content-type': 'application/json' } });
    }
  }
}

const shownBy = (answers: readonly Answer[], route: string): boolean => answers.some((answer) => answer.route === route && answer.status < 300 && answer.body.includes('•'));

/** A drive of the sweep, made once whichever test asks first: the inventory reads the answers of them all, so it does not depend on the order of the tests. */
function once<T>(drive: () => Promise<T>): () => Promise<T> {
  let made: Promise<T> | undefined;
  return () => (made ??= drive());
}

const investigatorDrive = once(async () => {
  const { rig, recorded } = await fuzzApp('investigator', ROLES);
  await closedSetOf(rig);
  await sendReadCases(rig.app);
  await sendKeptCases(rig.app, recorded.answers);
  return { rig, recorded };
});

/** A Viewer opens no investigation, so the one they read back is one they made before their role changed: the first answer recorded. */
const viewerDrive = once(async () => {
  const { rig, recorded, become } = await fuzzApp('investigator', ROLES);
  const open = READ_CASES.find((read) => read.url === '/v1/investigations');
  await rig.app.inject({ method: 'POST', url: '/v1/investigations', payload: JSON.stringify(open?.body), headers: { 'content-type': 'application/json' } });
  become('viewer');
  await sendReadCases(rig.app);
  await sendKeptCases(rig.app, recorded.answers);
  return recorded;
});

const exportDrive = once(async () => {
  const recorded = recording();
  const rig = await startExportRig({ policy: ROLES, principals: { resolve: () => Promise.resolve(personOf('investigator')) }, logLines: recorded.logs, store: watched(memoryAppStore(), recorded.kept), widgetMapping: { pii: SENTINEL_PII }, name: () => SENTINEL_VALUES['ownerName'] ?? '', widgetProps: () => SENTINEL_VALUES, links: ['L-1'] });
  watchAnswers(rig.app, recorded.answers);
  const investigation = await rig.open();
  for (const format of ['json', 'csv']) {
    for (const mask of [undefined, false, true]) {
      const created = await rig.create(investigation.id, { kind: 'view', format, entities: [el('widget', 'W-1'), el('widget', 'W-2')], ...(mask === undefined ? {} : { mask }) });
      expect(created.statusCode, created.body).toBeLessThan(300);
      const { id } = created.json() as { readonly id: string };
      await rig.get(id);
      const file = await rig.download(id);
      expect(file.body).toContain('•');
    }
  }
  recorded.events.push(...rig.events);
  await rig.stop();
  return recorded;
});

/** Each path of an AI answer, asked with `mask` absent, false and true. */
const DELIVERIES = PATHS.flatMap((path) =>
  [undefined, false, true].map((mask) => ({
    name: `${path.name}, mask ${String(mask)}`,
    drive: once(async () => {
      const recorded = recording();
      const writer = selectiveWriter();
      const person = { ...personOf('investigator'), grants: [{ sourceId: 'demo', viewSensitive: false }] };
      const rig = await startDeliveryRig(writer, { policy: ROLES, principals: { resolve: () => Promise.resolve(person) }, name: () => SENTINEL_VALUES['ownerName'] ?? '', logLines: recorded.logs, store: watched(memoryAppStore(), recorded.kept) });
      try {
        watchAnswers(rig.app, recorded.answers);
        askingWith(rig.app, mask);
        const perform = await path.prepare({ rig, writer });
        const scripted = UNNAMED_REPLIES[path.name];
        if (scripted === undefined) path.healthy(await perform());
        else {
          rig.stub.script(...scripted);
          const answer = await perform();
          expect(answer.body).toContain('"status":"answered"');
        }
        recorded.events.push(...rig.events);
        // what was sent to the model is an output too, and so is what the threads hold
        recorded.kept.push(JSON.stringify(rig.stub.bodies), rig.threadsKept());
        return recorded;
      } finally {
        await rig.stop();
      }
    }),
  })),
);

describe('no output shows a marked value to a person the policy masks', () => {
  it('every read an investigator can make with every choice the mapping allows', async () => {
    const { rig, recorded } = await investigatorDrive();
    expect(leaksOf(recorded)).toEqual([]);
    for (const route of ['GET /v1/entities/:sourceId/:entityType/:stableId', 'POST /v1/entities/lookup', 'POST /v1/search/entities', 'POST /v1/graph/expand', 'POST /v1/graph/derived-neighbors', 'POST /v1/graph/paths', 'POST /v1/graph/read-refs', 'POST /v1/templates/:id/run', 'POST /v1/patterns/run']) expect(shownBy(recorded.answers, route), `${route} answered a masked value`).toBe(true);
    // the degree cache was in use: some preview was answered from it, with no read
    const previews = recorded.answers.filter((answer) => answer.route === 'POST /v1/graph/preview-expansion' && answer.status < 300).length;
    expect(rig.executor.calls.filter((call) => call.templateId.startsWith('degree-preview')).length).toBeLessThan(previews);
    // the sweep had cursors of every paged read to read, and a cache that was given these elements
    expect([...pagedBy(recorded.answers)].sort()).toEqual(['entity-related', 'entity-search', 'expand-neighbors']);
    expect(degreeCacheSeen.join('')).toContain('W-1');
  }, 120_000);

  it('every read a viewer can make', async () => {
    const recorded = await viewerDrive();
    expect(leaksOf(recorded)).toEqual([]);
    // every read is served to a viewer, and each that returns properties returns them masked; opening an investigation, which saves one, is refused
    const asViewer = recorded.answers.slice(1);
    expect(asViewer.filter((answer) => answer.status >= 400).map((answer) => `${answer.route} ${answer.status}`)).toEqual(Array(3).fill('POST /v1/investigations 403'));
    for (const read of READ_CASES.filter((entry) => entry.shows && entry.url !== '/v1/investigations')) expect(shownBy(asViewer, read.method === 'GET' ? 'GET /v1/entities/:sourceId/:entityType/:stableId' : `${read.method} ${read.url}`), read.name).toBe(true);
  });

  it('every file an export writes, and every answer about it', async () => {
    expect(leaksOf(await exportDrive())).toEqual([]);
  });

  it.each(DELIVERIES)('AI delivery: $name', async ({ drive }) => {
    expect(leaksOf(await drive())).toEqual([]);
  });
});

describe('the sweep can fail', () => {
  it('reports the marked values when the floor is off', async () => {
    const { rig, recorded } = await fuzzApp('investigator', maskingPolicy(() => false));
    await sendReadCases(rig.app);
    const found = leaksOf(recorded);
    for (const value of Object.values(SENTINEL_VALUES)) expect(found.some((line) => line.endsWith(value)), value).toBe(true);
  });

  it('reports a marked value that only a cursor holds, and one that only the degree cache holds', async () => {
    const value = SENTINEL_VALUES['ownerName'] ?? '';
    const binding = { source: 'demo', principal: 'p', policyVersion: '1', filterHash: 'f', sort: 'observed', target: 'entity-search', targetVersion: '1' };
    const inCursor = recording();
    inCursor.answers.push({ route: 'planted', status: 200, headers: '', body: JSON.stringify({ nextCursor: createCursorCodec({ key: TEST_CURSOR_KEY, clock: () => 0 }).mint(binding, { after: value }) }) });
    expect(inCursor.answers[0]?.body).not.toContain(value);
    expect(leaksOf(inCursor)).toEqual([`answer 0 of planted holds ${value}`]);

    const before = degreeCacheSeen.length;
    createDegreeCache().set({ sourceId: 'demo', configHash: 'c', principalId: 'p', role: 'investigator', policyVersion: '1', entityType: 'widget', stableId: value, mask: true, verdictRevision: 0 }, { total: { value: 0, quality: 'exact', scope: 'source' }, groups: [], warnings: [] } as never);
    expect(leaksOf(recording())).toEqual([`the degree cache holds ${value}`]);
    degreeCacheSeen.splice(before);
  });

  it('sees the request hook missing even though the gate still masks', async () => {
    // a check of a definition reads nothing from the source and takes its mask from the request and from the person's decision. The policy here masks in its first answer about the person alone: with the hook
    // that answer is the hook's, so what the route says of a condition on a masked property is the hook's doing, and the answer carries the header only the hook sets
    const checkedBy = async (first: boolean): Promise<{ readonly status: string; readonly floor: unknown }> => {
      let asked = 0;
      const policy: PolicyProvider = { ...maskingPolicy(() => false), decidePerson: maskingPolicy(() => (asked += 1) === 1 && first).decidePerson };
      const rig = await startExportRig({ policy, gatePolicy: maskingPolicy(), gadgetMapping: { filterable: ['region'], pii: [{ property: 'region', class: 'text' }] } });
      const condition = { op: 'eq', on: 'neighbor', property: 'region', value: { kind: 'text', value: 'a' } };
      const definition = { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget', conditions: [condition] }] };
      const response = await rig.app.inject({ method: 'POST', url: '/v1/patterns/validate', payload: { sourceId: 'demo', definition } });
      await rig.stop();
      return { status: (response.json() as { readonly status: string }).status, floor: response.headers[MASK_FLOOR_HEADER] };
    };
    expect(await checkedBy(true)).toEqual({ status: 'invalid', floor: 'policy' });
    expect(await checkedBy(false)).toEqual({ status: 'ok', floor: undefined });
  });
});

/** The operations this file does not drive and that are not listed as returning no value, each with the test that proves its masking. */
const PROVED_ELSEWHERE: Readonly<Record<string, readonly string[]>> = {
  'services/api/src/patterns/saved-pattern-masked.test.ts': ['GET /v1/patterns', 'PUT /v1/patterns/:id'],
  'services/api/src/investigations/oversight-masked.test.ts': ['GET /v1/investigations/:id/oversight'],
  'services/api/src/lookup/send.test.ts': ['POST /v1/lookup/prepare', 'POST /v1/lookup/send'],
  'services/api/src/evidence/pack-read-route.test.ts': ['POST /v1/investigations/:id/evidence-packs', 'GET /v1/evidence-packs/:id', 'GET /v1/evidence-packs/:id/download'],
  'ee/ask/src/agent-run/run-status.test.ts': ['GET /v1/agent/investigations/:id/runs/:runId'],
  'ee/ask/src/record-masking.test.ts': ['GET /v1/agent/investigations/:id/runs/:runId/result', 'POST /v1/investigations/:id/checked-lists'],
  'ee/ask/src/agent-run/continuation-describe.test.ts': ['GET /v1/agent/investigations/:id/runs/:runId/continuation', 'POST /v1/agent/investigations/:id/runs/:runId/continuation'],
  'ee/ask/src/agent-run/checked-list.test.ts': ['GET /v1/agent/investigations/:id/runs/:runId/checked-list'],
  'ee/ask/src/agent-run/saved-list-audience.test.ts': ['GET /v1/investigations/:id/checked-list'],
  'services/api/src/profile/agent-start.test.ts': ['POST /v1/agent/investigations/:id/runs'],
  'ee/ask/src/assistant/screening-masked.test.ts': ['GET /v1/investigations/:id/screenings/:screeningId'],
};

const NOT_SWEPT: Readonly<Record<string, { readonly reason: string; readonly provedBy?: string }>> = Object.fromEntries([
  ...Object.entries(NO_VALUE).flatMap(([reason, operations]) => operations.map((operation) => [operation, { reason }] as const)),
  ...Object.entries(PROVED_ELSEWHERE).flatMap(([provedBy, operations]) => operations.map((operation) => [operation, { reason: 'proved by its own test', provedBy }] as const)),
]);

/** The routes that answered some drive of this file. */
async function driven(): Promise<ReadonlySet<string>> {
  const recorded = [(await investigatorDrive()).recorded, await viewerDrive(), await exportDrive()];
  for (const delivery of DELIVERIES) recorded.push(await delivery.drive());
  return new Set(recorded.flatMap((each) => each.answers.filter((answer) => answer.status < 400).map((answer) => answer.route)));
}

describe('the inventory of the sweep', () => {
  it('has every operation of the API document either driven above or named with its reason, and no name for one that is gone', async () => {
    const hit = await driven();
    const documented = documentedOperations();
    expect(documented.filter((operation) => !hit.has(operation) && !(operation in NOT_SWEPT))).toEqual([]);
    expect(Object.keys(NOT_SWEPT).filter((operation) => !documented.includes(operation) || hit.has(operation))).toEqual([]);
  }, 240_000);

  it('drives every route that takes mask, or names the test that proves it under the policy', async () => {
    const hit = await driven();
    for (const route of Object.keys(MASKED_ROUTES).filter((key) => !hit.has(key))) {
      const proof = new URL(`../../../../${NOT_SWEPT[route]?.provedBy ?? 'no-proof-named'}`, import.meta.url);
      expect(existsSync(proof), route).toBe(true);
      expect(readFileSync(proof, 'utf8'), route).toMatch(/maskingPolicy|policyMasks|createRolePolicy/);
    }
  }, 240_000);
});
