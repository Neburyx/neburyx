import { existsSync, rmSync } from 'node:fs';
import { createRolePolicy } from '@neburyx/ee-policy';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';
import { afterAll, describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, AuditSink, PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { DONE, PATHS, ROUTE_TO_W1 } from '../testing/ai-delivery-paths.js';
import { selectiveWriter, startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { memoryAppStore } from '../testing/app-store.js';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { closedSetOf } from '../testing/fuzz-closed-set.js';
import { FUZZ_ENTITIES, FUZZ_SOURCE, FUZZ_TIGHT_SOURCE, FUZZ_TWIN_SOURCE, fuzzMappingOf, respond, startFuzzRig, type FuzzRigOptions } from '../testing/fuzz-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { documentedOperations, READ_CASES, SENTINEL_PII, SENTINEL_VALUES, sentinelsIn, withSentinels } from '../testing/masking-sweep.js';
import { MASKED_ROUTES } from './floor.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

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

/** Everything that left the application, and everything it kept, that holds a sentinel. */
function leaksOf(recorded: Recorded): string[] {
  return [
    ...recorded.answers.flatMap((answer, index) => sentinelsIn(`answer ${index} of ${answer.route}`, `${answer.body}\n${answer.headers}`)),
    ...sentinelsIn('the log', recorded.logs.join('')),
    ...sentinelsIn('the audit events', JSON.stringify(recorded.events)),
    ...sentinelsIn('what is kept', recorded.kept.join('\n')),
  ];
}

type App = Awaited<ReturnType<typeof startFuzzRig>>['app'];

/** Records every answer of the application under the route that gave it. */
function watchAnswers(app: App, into: Answer[]): void {
  const inject = app.inject.bind(app) as (options: InjectOptions) => Promise<LightMyRequestResponse>;
  const routes = registeredRoutesOf(app);
  Reflect.set(app, 'inject', async (options: InjectOptions) => {
    const response = await inject(options);
    const method = String(options.method ?? 'GET');
    const path = String(options.url).split('?')[0] ?? '';
    const found = routes.find((route) => route.method === method && new RegExp(`^${route.url.replace(/:[A-Za-z]+/g, '[^/]+')}$`).test(path));
    into.push({ route: found === undefined ? `${method} ${path}` : `${method} ${found.url}`, status: response.statusCode, body: response.body, headers: JSON.stringify(response.headers) });
    return response;
  });
}

async function fuzzApp(role: 'investigator' | 'viewer', policy: PolicyProvider) {
  const recorded = recording();
  const sink: AuditSink = { record: (event) => (recorded.events.push(event), Promise.resolve()) };
  const defaults = communitySeams();
  const person = personOf(role);
  const seams: Partial<Seams> = { policy, principals: { resolve: () => Promise.resolve(person) }, coordinator: watched(defaults.coordinator, recorded.kept), audit: sink, readAudit: sink, privilegedAudit: sink };
  const options: FuzzRigOptions = { mapping: MAPPING, seams, store: watched(memoryAppStore(), recorded.kept), logLines: recorded.logs, respond: async (call) => (call.templateId.startsWith('degree-preview') ? { status: 'rows', rows: [{ c0: 3, c1: 2 }] } : withSentinels(await respond(call))) };
  const rig = await startFuzzRig(options);
  watchAnswers(rig.app, recorded.answers);
  return { rig, recorded };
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

/** An answer that names nobody: under the mask a sentence that repeats a name is not supported by what was read, and the turn would answer nothing. */
const UNNAMED = JSON.stringify({ sentences: [{ text: 'Widget W-1 is listed.', cites: ['r1'] }] });
const UNNAMED_REPLIES: Readonly<Record<string, readonly string[]>> = { '5 assistant turn, JSON': [ROUTE_TO_W1, DONE, UNNAMED], '5 assistant turn, NDJSON': [ROUTE_TO_W1, DONE, UNNAMED], '6 confirmation resume': [DONE, UNNAMED] };

const HIT = new Set<string>();
const note = (answers: readonly Answer[]): void => {
  for (const answer of answers) if (answer.status < 400) HIT.add(answer.route);
};

describe('no output shows a marked value to a person the policy masks', () => {
  it('every read an investigator can make with every choice the mapping allows', async () => {
    const { rig, recorded } = await fuzzApp('investigator', ROLES);
    await closedSetOf(rig);
    await sendReadCases(rig.app);
    await sendKeptCases(rig.app, recorded.answers);
    note(recorded.answers);
    expect(leaksOf(recorded)).toEqual([]);
    for (const route of ['GET /v1/entities/:sourceId/:entityType/:stableId', 'POST /v1/entities/lookup', 'POST /v1/search/entities', 'POST /v1/graph/expand', 'POST /v1/graph/derived-neighbors', 'POST /v1/graph/paths', 'POST /v1/graph/read-refs', 'POST /v1/templates/:id/run', 'POST /v1/patterns/run']) expect(shownBy(recorded.answers, route), `${route} answered a masked value`).toBe(true);
  }, 120_000);

  it('every read a viewer can make', async () => {
    const { rig, recorded } = await fuzzApp('viewer', ROLES);
    await sendReadCases(rig.app);
    await sendKeptCases(rig.app, recorded.answers);
    note(recorded.answers);
    expect(leaksOf(recorded)).toEqual([]);
    // every case is served to a viewer, and each that returns properties returns them masked
    expect(recorded.answers.filter((answer) => answer.status >= 400).map((answer) => `${answer.route} ${answer.status}`)).toEqual([]);
    for (const read of READ_CASES.filter((entry) => entry.shows)) expect(shownBy(recorded.answers, read.method === 'GET' ? 'GET /v1/entities/:sourceId/:entityType/:stableId' : `${read.method} ${read.url}`), read.name).toBe(true);
  });

  it('every file an export writes, and every answer about it', async () => {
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
    note(recorded.answers);
    expect(leaksOf(recorded)).toEqual([]);
    await rig.stop();
  });

  it.each(PATHS)('AI delivery: $name', async (path) => {
    const recorded = recording();
    const writer = selectiveWriter();
    const person = { ...personOf('investigator'), grants: [{ sourceId: 'demo', viewSensitive: false }] };
    const rig = await startDeliveryRig(writer, { policy: ROLES, principals: { resolve: () => Promise.resolve(person) }, name: () => SENTINEL_VALUES['ownerName'] ?? '', logLines: recorded.logs, store: watched(memoryAppStore(), recorded.kept) });
    try {
      watchAnswers(rig.app, recorded.answers);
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
      note(recorded.answers);
      expect(leaksOf(recorded)).toEqual([]);
    } finally {
      await rig.stop();
    }
  });
});

describe('the sweep can fail', () => {
  it('reports the marked values when the floor is off', async () => {
    const { rig, recorded } = await fuzzApp('investigator', maskingPolicy(() => false));
    await sendReadCases(rig.app);
    const found = leaksOf(recorded);
    for (const value of Object.values(SENTINEL_VALUES)) expect(found.some((line) => line.endsWith(value)), value).toBe(true);
  });

  it('sees the request hook missing even though the gate still masks', async () => {
    const headerOfGadgets = async (app: PolicyProvider): Promise<string> => {
      const rig = await startExportRig({ policy: app, gatePolicy: maskingPolicy() });
      const investigation = await rig.open();
      const created = await rig.create(investigation.id, { kind: 'view', format: 'json', entities: [el('gadget', 'GT-1')] });
      const file = await rig.download((created.json() as { readonly id: string }).id);
      await rig.stop();
      return (JSON.parse(file.body) as { readonly header: { readonly masking: unknown } }).header.masking as string;
    };
    expect(await headerOfGadgets(maskingPolicy())).not.toBe('off');
    expect(await headerOfGadgets(maskingPolicy(() => false))).toBe('off');
  });
});

/** The operations this file does not drive, each with why: it returns no value of the source, or a named test proves its masking. */
const NO_VALUE: Readonly<Record<string, readonly string[]>> = {
  'health, sign-in and the account of a person': ['GET /healthz', 'GET /readyz', 'GET /v1/auth/sign-in', 'POST /v1/auth/logout', 'POST /v1/auth/oidc/login', 'GET /v1/auth/oidc/callback', 'GET /v1/auth/oidc/logout', 'POST /v1/auth/local/login', 'POST /v1/auth/local/mfa', 'POST /v1/auth/local/links/redeem', 'GET /v1/me', 'POST /v1/me/password', 'GET /v1/me/preferences', 'PUT /v1/me/preferences'],
  'what is configured, from the mapping and the settings': ['GET /v1/ai/status', 'GET /v1/sources', 'GET /v1/sources/:id/profile', 'POST /v1/sources/:id/test', 'GET /v1/watchlists', 'GET /v1/lookup/destinations', 'GET /v1/evidence-packs/status', 'GET /v1/agent/plan'],
  'a change of what the application keeps, answered with what the person sent or with nothing': ['PUT /v1/investigations/:id', 'DELETE /v1/investigations/:id', 'POST /v1/investigations/:id/restore', 'POST /v1/investigations/:id/status', 'PUT /v1/investigations/:id/draft', 'POST /v1/investigations/:id/views', 'PUT /v1/investigations/:id/views/:viewId', 'POST /v1/investigations/:id/views/:viewId/restore', 'POST /v1/investigations/:id/views/:viewId/delete', 'GET /v1/patterns', 'PUT /v1/patterns/:id', 'DELETE /v1/patterns/:id', 'POST /v1/patterns/:id/copy', 'POST /v1/lookup/deny', 'POST /v1/assistant/investigations/:id/thread/clear', 'POST /v1/agent/investigations/:id/runs/:runId/cancel'],
  'a list of records by their names, counts and dates': ['GET /v1/evidence-packs', 'GET /v1/investigations/:id/evidence-packs', 'POST /v1/assistant/threads/lookup'],
};

const PROVED_ELSEWHERE: Readonly<Record<string, readonly string[]>> = {
  'services/api/src/lookup/send.test.ts': ['POST /v1/lookup/prepare', 'POST /v1/lookup/send'],
  'ee/evidence/src/pack-routes.test.ts': ['POST /v1/investigations/:id/evidence-packs'],
  'services/api/src/evidence/pack-read-route.test.ts': ['GET /v1/evidence-packs/:id', 'GET /v1/evidence-packs/:id/download'],
  'ee/ask/src/agent-run/run-status.test.ts': ['POST /v1/agent/investigations/:id/runs', 'GET /v1/agent/investigations/:id/runs/:runId', 'GET /v1/agent/investigations/:id/runs/:runId/result', 'GET /v1/agent/investigations/:id/runs/:runId/continuation', 'POST /v1/agent/investigations/:id/runs/:runId/continuation'],
  'ee/ask/src/agent-run/checked-list.test.ts': ['GET /v1/agent/investigations/:id/runs/:runId/checked-list', 'GET /v1/investigations/:id/checked-list', 'POST /v1/investigations/:id/checked-lists'],
  'ee/ask/src/assistant/screening-route.test.ts': ['GET /v1/investigations/:id/screenings/:screeningId'],
};

const NOT_SWEPT: Readonly<Record<string, { readonly reason: string; readonly provedBy?: string }>> = Object.fromEntries([
  ...Object.entries(NO_VALUE).flatMap(([reason, operations]) => operations.map((operation) => [operation, { reason }] as const)),
  ...Object.entries(PROVED_ELSEWHERE).flatMap(([provedBy, operations]) => operations.map((operation) => [operation, { reason: 'proved by its own test', provedBy }] as const)),
]);

describe('the inventory of the sweep', () => {
  it('has every operation of the API document either driven above or named with its reason, and no name for one that is gone', () => {
    const documented = documentedOperations();
    expect(documented.filter((operation) => !HIT.has(operation) && !(operation in NOT_SWEPT))).toEqual([]);
    expect(Object.keys(NOT_SWEPT).filter((operation) => !documented.includes(operation) || HIT.has(operation))).toEqual([]);
  });

  it('drives every route that takes mask, or names the test that proves it', () => {
    for (const route of Object.keys(MASKED_ROUTES).filter((key) => !HIT.has(key))) {
      const proof = NOT_SWEPT[route]?.provedBy;
      expect(proof, route).toBeDefined();
      expect(existsSync(new URL(`../../../../${proof ?? ''}`, import.meta.url)), route).toBe(true);
    }
  });
});
