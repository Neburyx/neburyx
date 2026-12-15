import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_ENABLED_VARIABLE, meResponseSchema, ssoLoginResponseSchema } from '@neburyx/contracts';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import { CLIENT_ID, CLIENT_SECRET, TEST_GROUPS, startTestIdp, testBrowser, type TestIdp } from '@neburyx/test-idp';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, expect } from 'vitest';
import { assembleGate } from '../gate/assemble.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { SourceGate, SourceGateOptions } from '../gate/source-gate.js';
import { composeProfileExtensions } from '../profile/compose.js';
import { parseMapping } from '../mapping/load.js';
import { packPatternsOf } from '../mapping/pack-patterns.js';
import { makeAskFolder, removeAskFolders } from './ask-folder.js';
import { entityRows, plainNode } from './entity-fixtures.js';
import { TestExecutor } from './gate.js';
import { baseSource, fileOf } from './mapping.js';
import { withOnlineIndexes } from './search-fixtures.js';
import { codeOf, HOST, ORIGIN, SECURE_ORIGIN, useSignInRig } from './sign-in-rig.js';
import { USER_BASED } from './totp-key.js';

export type Mode = 'user_based' | 'sso';

export const MODES: readonly Mode[] = ['user_based', 'sso'];

/** What every request carries to be read as sent over secure transport to this installation, by way of its trusted proxy. */
export const SECURE = { host: new URL(SECURE_ORIGIN).host, 'x-forwarded-proto': 'https' } as const;

/** A person signed in the way their mode signs people in: what their browser holds, and who they are. */
export interface Session {
  readonly userId: string;
  readonly cookie: string;
  readonly proof: string;
}

export interface Sent {
  readonly method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE';
  readonly url: string;
  readonly payload?: object | string;
  readonly headers?: Readonly<Record<string, string>>;
}

const SOURCE = baseSource({
  id: 'demo',
  entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId', link: 'https://records.example.test/w/{widgetId}' }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }],
  relationships: [{ type: 'LINKS', from: 'widget', to: 'gizmo' }],
  budgets: { requests_per_minute: 100_000 },
});
const WIDGET = plainNode(['Widget'], { widgetId: 'W-1' });
const NO_MATCH = { a: WIDGET, bounded: false, stopListed: false, heavy: [], x: null, mid: [], r1: null, hops: 1 };

/** A source that answers any entity with one widget and any pattern with no match. */
function scripted(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId === 'pattern') return Promise.resolve({ status: 'rows', rows: [NO_MATCH] });
  if (call.templateId === 'pattern-count') return Promise.resolve({ status: 'rows', rows: [{ matches: 0, bounded: false, stopListed: false, supernodes: 0 }] });
  if (call.templateId === 'entity-load-many') {
    const refs = Array.isArray(call.parameters['refs']) ? call.parameters['refs'] : [];
    return Promise.resolve({ status: 'rows', rows: refs.map((_ref, i) => ({ i, dup: false, n: WIDGET })) });
  }
  return Promise.resolve(entityRows(WIDGET));
}

const cookiesOf = (answer: LightMyRequestResponse): string[] => [answer.headers['set-cookie']].flat().filter((line): line is string => typeof line === 'string');
const pairOf = (answer: LightMyRequestResponse, name: string): string => cookiesOf(answer).find((line) => line.startsWith(`${name}=`) || line.startsWith(`__Host-${name}=`))?.split(';', 1)[0] ?? '';

const filesUnder = (folder: string): readonly (readonly [string, string])[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .filter((name) => statSync(join(folder, name)).isFile())
    .sort()
    .map((name) => [name, readFileSync(join(folder, name), 'base64')] as const);

/**
 * The application as the image composes it, with every route of a person mounted, over a real Postgres and a scripted source, in either sign-in mode. It is behind a trusted proxy on secure
 * transport, or, when installed `onLoopback`, reached by cleartext on this machine.
 * Sessions come only from that mode's sign-in. Call it once at the top of a test file; `forgetCodeStatement` is as for `useSignInRig`.
 */
export function useInstallations(options: { readonly forgetCodeStatement: string }) {
  let work: string | undefined;
  let idp: TestIdp | undefined;
  let installations = 0;
  // registered before the rig's own hooks, which therefore close the application before the folders and the provider go
  afterAll(async () => {
    try {
      await idp?.stop();
    } finally {
      try {
        if (work !== undefined) rmSync(work, { recursive: true, force: true });
      } finally {
        removeAskFolders();
      }
    }
  });
  const rig = useSignInRig(options);

  beforeAll(async () => {
    work = mkdtempSync(join(tmpdir(), 'nbx-installation-'));
    const keyFile = join(work, 'key.pem');
    writeFileSync(keyFile, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), { mode: 0o600 });
    chmodSync(keyFile, 0o600);
    idp = await startTestIdp({ redirectUris: [SECURE_ORIGIN, ORIGIN].map((origin) => `${origin}/v1/auth/oidc/callback`) });
  });

  return async function install(mode: Mode, { onLoopback = false }: { readonly onLoopback?: boolean } = {}) {
    if (work === undefined || idp === undefined) throw new Error('the installation is used inside a test');
    const provider = idp;
    const publicUrl = onLoopback ? ORIGIN : SECURE_ORIGIN;
    const base: Readonly<Record<string, string>> = onLoopback ? { host: HOST } : SECURE;
    const name = `${mode}-${(installations += 1)}`;
    const exportFolder = join(work, `${name}-exports`);
    const evidenceFolder = join(work, `${name}-evidence`);
    mkdirSync(exportFolder, { mode: 0o700 });
    mkdirSync(evidenceFolder, { mode: 0o700 });
    const auth =
      mode === 'sso'
        ? { mode, sign_in_limits: { per_address: 1000 }, sso: { issuer: provider.issuer, client_id: CLIENT_ID, client_secret_env: 'OIDC_CLIENT_SECRET', roles: { investigator: [TEST_GROUPS.investigator] } } }
        : { ...USER_BASED, sign_in_limits: { per_address: 1000 } };
    const file = rig.mappingFile(name, { auth, server: { public_url: publicUrl, ...(onLoopback ? {} : { trusted_proxies: ['127.0.0.1'] }) }, sources: [SOURCE] });
    const mapping = parseMapping(fileOf(SOURCE), 'neburyx.yaml');
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('the mapping has a source');
    const executor = new TestExecutor(withOnlineIndexes(source, scripted));
    const openSourceGate = ({ env: _env, ...given }: SourceGateOptions): SourceGate => ({ ...assembleGate({ ...given, executor }), close: () => Promise.resolve() });
    const running = await rig.running(file, {
      load: async () => composeProfileExtensions([createEnterpriseExtension(), createEvidenceExtension()]),
      env: {
        NEBURYX_ASK_API_KEY: 'not-a-real-key',
        [AGENT_ENABLED_VARIABLE]: 'on',
        NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']),
        NEBURYX_EVIDENCE_SIGNING_KEY_FILE: join(work, 'key.pem'),
        NEBURYX_EVIDENCE_STORE_DIR: evidenceFolder,
        NEBURYX_EXPORT_DIR: exportFolder,
        DEMO_USER: 'synthetic',
        DEMO_PASSWORD: 'synthetic',
        OIDC_CLIENT_SECRET: CLIENT_SECRET,
      },
      io: { openSourceGate, tasks: [], startupProblem: () => undefined, pingIntervalMs: 3_600_000 },
    });
    const app = running.app();

    const signedIn = async (cookie: string, userId: string): Promise<Session> => {
      const answer = await app.inject({ url: '/v1/me', headers: { ...base, cookie } });
      expect(answer.statusCode, answer.body).toBe(200);
      expect(meResponseSchema.parse(answer.json()).principal.id).toBe(userId);
      return { userId, cookie, proof: String(answer.headers['x-neburyx-proof']) };
    };

    /** Sends a person to the provider; gives the address it sends the browser back to, and the presenting of it. */
    const returnedFromProvider = async (subject: string) => {
      const facts = await app.inject({ url: '/v1/auth/sign-in', headers: { ...base, 'x-neburyx-proof-request': '1' } });
      const headers = { ...base, origin: publicUrl, cookie: String(facts.headers['set-cookie']).split(';', 1)[0] ?? '', 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
      const started = await app.inject({ method: 'POST', url: '/v1/auth/oidc/login', headers, payload: {} });
      const answer = ssoLoginResponseSchema.parse(started.json());
      if (answer.outcome !== 'redirect') throw new Error(`the sign-in did not start: ${answer.outcome}`);
      const address = new URL(await testBrowser(provider.issuer).signIn(answer.authorizationUrl, subject));
      const present = () => app.inject({ url: `${address.pathname}${address.search}`, headers: { ...base, cookie: pairOf(started, 'nbx_oidc'), 'sec-fetch-site': 'cross-site' } });
      return { address, present };
    };

    const ssoSignIn = async (subject: string): Promise<Session> => {
      const answer = await (await returnedFromProvider(subject)).present();
      const cookie = pairOf(answer, 'nbx_session');
      expect(cookie, `${subject}: ${String(answer.headers['location'])}`).not.toBe('');
      const [user] = await running.sql('SELECT id FROM users WHERE issuer = $1 AND subject = $2', [provider.issuer, subject]);
      return signedIn(cookie, String(user?.['id']));
    };

    const localSignIn = async (login: string): Promise<Session> => {
      const account = await running.account(login);
      const browser = await running.browser();
      const answer = await browser.mfa(await browser.login(login), codeOf(account.key));
      expect(answer.statusCode, answer.body).toBeLessThan(300);
      return signedIn(pairOf(answer, 'nbx_session'), account.id);
    };

    const call = (session: Session | undefined, sent: Sent) =>
      app.inject({
        method: sent.method,
        url: sent.url,
        headers: {
          ...base,
          origin: publicUrl,
          'sec-fetch-site': 'same-origin',
          ...(session === undefined ? {} : { cookie: session.cookie, 'x-neburyx-proof': session.proof }),
          ...(sent.payload === undefined ? {} : { 'content-type': 'application/json' }),
          ...sent.headers,
        },
        ...(sent.payload === undefined ? {} : { payload: sent.payload }),
      });

    return {
      ...running,
      app,
      call,
      executor,
      /** What the source's mapping and pattern list are at, as a run records them. */
      versions: { mapping: source.configHash, patterns: packPatternsOf(source).version },
      returnedFromProvider,
      people: mode === 'sso' ? { first: 'ines.investigator', second: 'sam.several', nogroup: 'nora.nogroup' } : { first: 'ada.example', second: 'bea.example', nogroup: 'cal.example' },
      signIn: (who: string) => (mode === 'sso' ? ssoSignIn(who) : localSignIn(who)),
      /** Puts the recorded activity of a live session, and of its person, far enough back that a renewal would be written. */
      age: async (session: Session): Promise<void> => {
        await running.sql(`UPDATE sessions SET last_seen_at = last_seen_at - interval '5 minutes' WHERE user_id = $1`, [session.userId]);
        await running.sql(`UPDATE users SET last_active_at = last_active_at - interval '5 minutes' WHERE id = $1`, [session.userId]);
      },
      /** Every file the application keeps outside its database. */
      files: () => [filesUnder(exportFolder), filesUnder(evidenceFolder)],
      /** Every row of every table but the audit events. */
      tables: async (): Promise<string> => {
        const names = (await running.sql(`SELECT format('%I.%I', table_schema, table_name) AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> 'audit_events' ORDER BY 1`)).map((row) => String(row['name']));
        const held = await Promise.all(names.map((table) => running.sql(`SELECT * FROM ${table} t ORDER BY t::text`)));
        return JSON.stringify(names.map((table, index) => [table, held[index]]));
      },
    };
  };
}

export type Installation = Awaited<ReturnType<ReturnType<typeof useInstallations>>>;
