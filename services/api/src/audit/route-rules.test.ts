import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_ENABLED_VARIABLE, type ExtensionCommand } from '@neburyx/contracts';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { createIdentityExtension as createSignInExtension } from '@neburyx/ee-auth';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, registeredRoutesOf, type AppOptions } from '../app.js';
import { COMMANDS } from '../commands.js';
import { createExportFileStore } from '../exports/store.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import type { RegisteredRoute } from '../permissions.js';
import { composeProfileExtensions } from '../profile/compose.js';
import { appOf, boot, PROVIDER, removeAgentBootFolders, withSource } from '../testing/agent-boot.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeAskFolder } from '../testing/ask-folder.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { PERSISTED_PAYLOADS, type PersistedPayload } from './persisted-payloads.js';
import { COMMAND_RULES, ROUTE_RULES, type AuditRule } from './route-rules.js';

type Rules = Readonly<Record<string, AuditRule>>;

const webRoot = makeWebRoot();
const exportDirectory = mkdtempSync(join(tmpdir(), 'nbx-route-rules-'));
const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
const guide = readFileSync(new URL('../../../../docs/audit-events.md', import.meta.url), 'utf8');
const listed = new Set([...guide.matchAll(/^\|\s*`([^`]+)`\s*\|\s*[a-z]+\s*\|\s*(queued|durable|privileged)\s*\|/gm)].map((row) => `${row[1]} ${row[2]}`));

const keyOf = ({ method, url }: RegisteredRoute): string => `${method} ${url}`;

function routesWithoutRule(routes: readonly RegisteredRoute[], rules: Rules): string[] {
  const gets = new Set(routes.filter((route) => route.method === 'GET').map((route) => route.url));
  const keys = routes.filter((route) => !(route.method === 'HEAD' && gets.has(route.url))).map(keyOf);
  return [...new Set(keys)].filter((key) => rules[key] === undefined);
}

const rulesWithout = (names: readonly string[], rules: Rules): string[] => Object.keys(rules).filter((name) => !names.includes(name));
const namesWithoutRule = (names: readonly string[], rules: Rules): string[] => names.filter((name) => rules[name] === undefined);
const routeOf = (entry: PersistedPayload): string => entry.route.replace(/\{([A-Za-z]+)\}/g, ':$1');

function faultOf(name: string, rule: AuditRule, payloads: readonly PersistedPayload[]): string | undefined {
  if ('events' in rule && rule.events.length === 0) return 'names no event';
  if ('events' in rule && rule.storedAnswer === undefined) return undefined;
  const unexplained = rule.releases === 'source' ? 'releases source data with no event and no reason' : 'has no event and no reason';
  if ('none' in rule) {
    if (payloads.some((entry) => routeOf(entry) === name)) return 'writes a reason of its own for a stored answer';
    return rule.none.trim() === '' ? unexplained : undefined;
  }
  const entry = payloads.find((candidate) => candidate.id === rule.storedAnswer);
  if (entry === undefined || routeOf(entry) !== name) return 'names a stored answer of another route';
  if (entry.disposition !== 'exempt') return 'names a stored answer that is recorded, so the row names its event';
  return entry.reason.trim() === '' ? unexplained : undefined;
}

const faultsOf = (rules: Rules, payloads: readonly PersistedPayload[] = PERSISTED_PAYLOADS): string[] =>
  Object.entries(rules).flatMap(([name, rule]) => {
    const fault = faultOf(name, rule, payloads);
    return fault === undefined ? [] : [`${name}: ${fault}`];
  });

const unlistedEventsOf = (rules: Rules): string[] =>
  Object.entries(rules).flatMap(([name, rule]) => ('events' in rule ? rule.events.filter((event) => !listed.has(`${event.name} ${event.path}`)).map((event) => `${name}: ${event.name} ${event.path}`) : []));

/** The words of each command: the built-in ones, each command of the extensions and each account command under `admin`. */
function commandNamesOf(builtIn: readonly string[], commands: readonly ExtensionCommand[]): string[] {
  return [
    ...builtIn.flatMap((word) => (word === 'source' ? ['source rebind'] : word === 'test-source' ? [word, `${word} --write-probe`] : word === 'type-rules' ? [word, `${word} record`] : [word])),
    ...commands.flatMap((command) => (command.name === 'admin' ? command.usage.split('\n').map((line) => line.split(' ').slice(0, 2).join(' ')) : [command.name])),
  ];
}

const extensionCommands = composeProfileExtensions([createIdentityExtension(), createEvidenceExtension(), createEnterpriseExtension()]).commands ?? [];
const commandNames = commandNamesOf(COMMANDS, extensionCommands);

let routes: RegisteredRoute[] = [];
/** The routes of the extensions that answer a repeated idempotency key from the stored answer. */
let keyedRoutes: readonly string[] = [];
/** The action each route of the AI extension names for a refused read, read from the started extension. */
let refusalActions: Readonly<Record<string, string>> = {};

const appWith = (more: Partial<AppOptions>) =>
  buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: testSourceGate(mapping).gate, exportFiles: createExportFileStore(exportDirectory), extension: createEvidenceExtension(), previewOn: true, ...more });

const sso = { issuer: 'https://id.example.test', clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' };

/** The application as a sign-in mode builds it: the routes of the mode are added when the sign-in code is configured. */
async function signInAppOf(mode: 'sso' | 'user_based') {
  const identity = createSignInExtension();
  const publicOrigin = 'http://localhost:8080';
  const signIn = mode === 'sso' ? { mode, sso, publicOrigin } : { mode, publicOrigin, totpKeyEnv: 'TOTP_KEY' };
  expect(await identity.configure?.({}, { ...SSO_SECRET_ENV, TOTP_KEY: Buffer.alloc(32).toString('base64') }, { sourceIds: [], signIn })).toMatchObject({ ok: true });
  return appWith({ identity, mapping: { ...mapping, auth: mode === 'sso' ? { mode, sso } : { mode } } });
}

beforeAll(async () => {
  const withAi = await boot({ ...PROVIDER, [AGENT_ENABLED_VARIABLE]: 'on', NEBURYX_CONFIG: withSource, NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) }, { appStore: memoryAppStore() });
  keyedRoutes = (withAi.extension.routeGroups ?? []).flatMap((group) => group.routes.filter((route) => route.idempotent !== undefined).map((route) => `${route.method} ${route.url}`));
  refusalActions = Object.fromEntries([...(withAi.extension.routeGroups ?? []), ...(createEvidenceExtension().routeGroups ?? [])].flatMap((group) => group.routes.flatMap((route) => (route.refusalAction === undefined ? [] : [[`${route.method} ${route.url}`, route.refusalAction]]))));
  const apps = [await appWith({}), await signInAppOf('sso'), await signInAppOf('user_based'), appOf(withAi)];
  routes = apps.flatMap((app) => registeredRoutesOf(app));
  await Promise.all(apps.map((app) => app.close()));
}, 60_000);

afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  rmSync(exportDirectory, { recursive: true, force: true });
  removeAgentBootFolders();
});

describe('the action of a refused read of an extension route', () => {
  it('is named by each route that reads a source or its elements again', () => {
    expect(refusalActions).toEqual({
      'POST /v1/ask': 'ask.question',
      'POST /v1/ask/continue': 'ask.continue',
      'POST /v1/summary': 'ai.case-summary.read',
      'POST /v1/assistant/turns': 'assistant.turn.closed',
      'GET /v1/investigations/:id/draft/ai-notes': 'ai.notes.read',
      'GET /v1/investigations/:id/screenings/:screeningId': 'screening.read',
      'GET /v1/agent/investigations/:id/runs/:runId/result': 'agent.run.result.read',
      'GET /v1/agent/investigations/:id/runs/:runId/checked-list': 'checked-list.read',
      'POST /v1/investigations/:id/checked-lists': 'checked-list.save',
      'GET /v1/investigations/:id/checked-list': 'checked-list.read',
      'GET /v1/evidence-packs/:id': 'evidence.pack.read',
      'GET /v1/evidence-packs/:id/download': 'evidence.pack.download',
    });
  });

  it('is one of the events its route’s rule names, the summary’s read excepted, whose success is that of the gate', () => {
    const outside = Object.entries(refusalActions).filter(([route, action]) => {
      const rule = ROUTE_RULES[route];
      return rule === undefined || !('events' in rule) || !rule.events.some((event) => event.name === action);
    });
    expect(outside).toEqual([['POST /v1/summary', 'ai.case-summary.read']]);
  });
});

describe('the written audit rule of each route', () => {
  it('has a row for every registered route, a HEAD following its GET', () => {
    expect(routes.map(keyOf)).toEqual(expect.arrayContaining(['GET /v1/auth/oidc/callback', 'POST /v1/auth/local/login', 'POST /v1/assistant/turns', 'GET /v1/evidence-packs/:id', 'HEAD /v1/patterns']));
    expect(routesWithoutRule(routes, ROUTE_RULES)).toEqual([]);
  });

  it('has no row for a route that is not registered', () => {
    expect(rulesWithout(routes.map(keyOf), ROUTE_RULES)).toEqual([]);
  });

  it('says for every row what it records or why it records nothing', () => {
    expect(faultsOf(ROUTE_RULES)).toEqual([]);
    expect(faultsOf(COMMAND_RULES, [])).toEqual([]);
  });

  it('records nothing for the person’s own facts and settings and for the mapping of a source, and says why', () => {
    for (const name of ['GET /v1/me', 'GET /v1/me/preferences', 'GET /v1/sources/:id/profile']) expect(ROUTE_RULES[name], name).toHaveProperty('none');
  });

  it('names a route added without a row, a HEAD with no GET among them', () => {
    expect(routesWithoutRule([...routes, { method: 'POST', url: '/v1/new-route', permission: 'principal' }, { method: 'HEAD', url: '/v1/new-head', permission: 'principal' }], ROUTE_RULES)).toEqual(['POST /v1/new-route', 'HEAD /v1/new-head']);
  });

  it('names a row whose route is gone', () => {
    expect(rulesWithout(routes.map(keyOf), { ...ROUTE_RULES, 'GET /v1/gone': { releases: 'nothing', none: 'gone' } })).toEqual(['GET /v1/gone']);
  });

  it('names a row that records nothing and gives no reason, and one that releases source data that way', () => {
    expect(faultsOf({ 'GET /v1/a': { releases: 'application', none: ' ' }, 'GET /v1/b': { releases: 'source', none: '' }, 'GET /v1/c': { releases: 'source', events: [] } })).toEqual([
      'GET /v1/a: has no event and no reason',
      'GET /v1/b: releases source data with no event and no reason',
      'GET /v1/c: names no event',
    ]);
  });

  it('names the event of a repeat on every route of an extension that takes a key', () => {
    const all = [...keyedRoutes, ...(createEvidenceExtension().routeGroups ?? []).flatMap((group) => group.routes.filter((route) => route.idempotent !== undefined).map((route) => `${route.method} ${route.url}`))];
    expect(all.length).toBeGreaterThanOrEqual(3);
    const without = all.filter((key) => {
      const rule = ROUTE_RULES[key];
      return rule === undefined || !('events' in rule) || !rule.events.some((event) => event.name === 'request.replay');
    });
    expect(without).toEqual([]);
  });

  it('takes the reason of a stored answer from the list, and asks for an event once the list records it', () => {
    expect(faultsOf({ 'GET /v1/sources': { releases: 'source', none: 'a second reason' }, 'GET /v1/other': { releases: 'source', storedAnswer: 'sources.stored-check' } })).toEqual([
      'GET /v1/sources: writes a reason of its own for a stored answer',
      'GET /v1/other: names a stored answer of another route',
    ]);
    const recorded = PERSISTED_PAYLOADS.map((entry) => ({ ...entry, disposition: 'delivery-event' as const }));
    expect(faultsOf(ROUTE_RULES, recorded).map((fault) => fault.split(': ')[0])).toEqual(['GET /v1/sources', 'GET /v1/investigations', 'GET /v1/exports/:id']);
  });
});

describe('the written audit rule of each command', () => {
  it('has a row for every command, and no row for another', () => {
    expect(commandNames).toEqual(expect.arrayContaining(['api', 'source rebind', 'test-source --write-probe', 'type-rules record', 'admin break-glass', 'grant', 'verify-audit', 'verify-pack']));
    expect(namesWithoutRule(commandNames, COMMAND_RULES)).toEqual([]);
    expect(rulesWithout(commandNames, COMMAND_RULES)).toEqual([]);
  });

  it('names a command added without a row, built in or from an extension', () => {
    const added: ExtensionCommand = { name: 'new-extension-command', usage: 'new-extension-command', run: async () => 0 };
    expect(namesWithoutRule(commandNamesOf([...COMMANDS, 'new-command'], [...extensionCommands, added]), COMMAND_RULES)).toEqual(['new-command', 'new-extension-command']);
  });
});

describe('the events the rules name', () => {
  it('are each listed by the audit guide on the same path', () => {
    expect(unlistedEventsOf(ROUTE_RULES)).toEqual([]);
    expect(unlistedEventsOf(COMMAND_RULES)).toEqual([]);
  });

  it('are named when the guide does not list them, or lists another path', () => {
    expect(unlistedEventsOf({ 'GET /v1/a': { releases: 'source', events: [{ name: 'entity.unknown', path: 'durable' }, { name: 'entity.load', path: 'queued' }] } })).toEqual(['GET /v1/a: entity.unknown durable', 'GET /v1/a: entity.load queued']);
  });
});

describe('a refusal that leaves no event', () => {
  it('is of one route only, and of a request that carries no credential', () => {
    expect(Object.entries(ROUTE_RULES).filter(([, rule]) => rule.refusalWithoutCredential !== undefined).map(([route]) => route)).toEqual(['GET /v1/me']);
  });
});
