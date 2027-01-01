import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AGENT_ENABLED_VARIABLE, meResponseSchema, ssoLoginResponseSchema, SYSTEM_ACTOR_ID, type ProfileExtension } from '@neburyx/contracts';
import { createEnterpriseExtension, openRunRecordRemoval } from '@neburyx/ee-ask';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import { CLIENT_ID, CLIENT_SECRET, TEST_GROUPS, startTestIdp, testBrowser, type TestIdp } from '@neburyx/test-idp';
import type { LightMyRequestResponse } from 'fastify';
import { totpStepAt } from '@neburyx/ee-auth/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { assembleGate } from '../gate/assemble.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { DEGREE_PREVIEW_BOUNDED_ID } from '../gate/templates/degree-preview.js';
import { DERIVED_RULE_RUN_ID } from '../gate/templates/derived-rule-run.js';
import type { SourceGate, SourceGateOptions } from '../gate/source-gate.js';
import type { Task } from '../jobs/tasks.js';
import type { StartIo } from '../start.js';
import { composeProfileExtensions } from '../profile/compose.js';
import { runTypeRulesCommand } from '../type-rules/command.js';
import { loadMappingFile } from '../mapping/load.js';
import { packPatternsOf } from '../mapping/pack-patterns.js';
import { makeAskFolder, removeAskFolders } from './ask-folder.js';
import { entityRows, plainNode } from './entity-fixtures.js';
import { TestExecutor } from './gate.js';
import { baseSource } from './mapping.js';
import { withOnlineIndexes } from './search-fixtures.js';
import { codeAt, codeOf, HOST, ORIGIN, PASSWORD, SECURE_ORIGIN, useSignInRig } from './sign-in-rig.js';
import { exportDirectory, webRoot } from './start-api.js';
import { TOTP_KEY_ENV, USER_BASED } from './totp-key.js';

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

type Declared = Readonly<Record<string, unknown>>;
const ENTITIES: readonly Declared[] = [{ type: 'widget', label: 'Widget', stable_id: 'widgetId', link: 'https://records.example.test/w/{widgetId}' }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }];
const SOURCE = baseSource({
  id: 'demo',
  entities: ENTITIES,
  relationships: [{ type: 'LINKS', from: 'widget', to: 'gizmo' }],
  budgets: { requests_per_minute: 100_000 },
});
const WIDGET = plainNode(['Widget'], { widgetId: 'W-1' });
const NO_MATCH = { a: WIDGET, bounded: false, stopListed: false, heavy: [], x: null, mid: [], r1: null, hops: 1 };

/** A source that answers any entity with one widget and any pattern with no match. */
function scripted(call: ExecuteCall): Promise<ExecuteOutcome> {
  // one count for the one pair a widget has in SOURCE
  if (call.templateId === DEGREE_PREVIEW_BOUNDED_ID) return Promise.resolve({ status: 'rows', rows: [{ c0: 1 }] });
  if (call.templateId === DERIVED_RULE_RUN_ID) return Promise.resolve({ status: 'rows', rows: [] });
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
  let installations = 0;
  // registered before the rig's own hooks, which therefore close the application before the folders go
  afterAll(() => {
    try {
      if (work !== undefined) rmSync(work, { recursive: true, force: true });
    } finally {
      try {
        rmSync(webRoot, { recursive: true, force: true });
        rmSync(dirname(exportDirectory), { recursive: true, force: true });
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
  });

  return async function install(mode: Mode, { onLoopback = false, auth: more = {}, breakGlass = false, moreEntities = [], moreSources = [], declares = {}, links, retention, env = {}, modelUrl, registered, answers, enterprise, io: moreIo = {}, identity, respond, removesOldRecords = false }: { readonly removesOldRecords?: boolean; readonly respond?: (call: ExecuteCall) => Promise<ExecuteOutcome> | undefined; /** What the source answers to the reads named here, in place of its usual answer. */ readonly answers?: (call: ExecuteCall) => ExecuteOutcome | undefined; readonly enterprise?: Parameters<typeof createEnterpriseExtension>[0]; readonly io?: Partial<StartIo>; readonly identity?: (built: ProfileExtension) => ProfileExtension; readonly links?: object; readonly retention?: object; readonly env?: Readonly<Record<string, string>>; readonly modelUrl?: string; readonly registered?: (tasks: readonly Task[]) => void; readonly onLoopback?: boolean; readonly auth?: Readonly<Record<string, unknown>> & { readonly mode?: never }; readonly breakGlass?: boolean; readonly moreEntities?: readonly Declared[]; readonly moreSources?: readonly Declared[]; readonly declares?: Declared } = {}) {
    if (work === undefined) throw new Error('the installation is used inside a test');
    const provider = mode === 'sso' ? await startTestIdp({ redirectUris: [SECURE_ORIGIN, ORIGIN].map((origin) => `${origin}/v1/auth/oidc/callback`) }) : undefined;
    let stopping: Promise<void> | undefined;
    const stopProvider = (): Promise<void> => (stopping ??= provider?.stop() ?? Promise.resolve());
    rig.opened.push(stopProvider);
    const idp = (): TestIdp => {
      if (provider === undefined) throw new Error('only an installation with single sign-on has a provider');
      return provider;
    };
    const publicUrl = onLoopback ? ORIGIN : SECURE_ORIGIN;
    const base: Readonly<Record<string, string>> = onLoopback ? { host: HOST } : SECURE;
    const name = `${mode}-${(installations += 1)}`;
    const exportFolder = join(work, `${name}-exports`);
    const evidenceFolder = join(work, `${name}-evidence`);
    mkdirSync(exportFolder, { mode: 0o700 });
    mkdirSync(evidenceFolder, { mode: 0o700 });
    const auth =
      mode === 'sso'
        ? { mode, sign_in_limits: { per_address: 1000 }, ...(breakGlass ? { totp_key_env: TOTP_KEY_ENV } : {}), sso: { issuer: idp().issuer, client_id: CLIENT_ID, client_secret_env: 'OIDC_CLIENT_SECRET', roles: { investigator: [TEST_GROUPS.investigator] } }, ...more }
        : { ...USER_BASED, sign_in_limits: { per_address: 1000 }, ...more };
    const declared = { ...SOURCE, entities: [...ENTITIES, ...moreEntities], ...declares };
    const fileDeclaring = (label: string, source: Declared) => rig.mappingFile(label, { auth, server: { public_url: publicUrl, ...(onLoopback ? {} : { trusted_proxies: ['127.0.0.1'] }) }, sources: [source, ...moreSources], ...(links === undefined ? {} : { links }), ...(retention === undefined ? {} : { retention }) });
    const file = fileDeclaring(name, declared);
    // read as the application reads it, with the sign-in block a rule needs
    const mapping = loadMappingFile(file);
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('the mapping has a source');
    const data = withOnlineIndexes(source, (call) => respond?.(call) ?? scripted(call));
    const executor = new TestExecutor((call) => {
      const own = answers?.(call);
      return own === undefined ? data(call) : Promise.resolve(own);
    });
    const openSourceGate = ({ env: _env, ...given }: SourceGateOptions): SourceGate => ({ ...assembleGate({ ...given, executor }), close: () => Promise.resolve() });
    // a first start of a file with type rules is refused until they are recorded
    const recordRules = async (databaseUrl: string, recorded = file): Promise<void> => {
      let stderr = '';
      const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) } };
      expect([await runTypeRulesCommand(['record'], { DATABASE_URL: databaseUrl, NEBURYX_CONFIG: recorded }, io), stderr]).toEqual([0, '']);
    };
    const options: Parameters<typeof rig.running>[1] = {
      ...('hidden_types' in declares ? { beforeStart: recordRules } : {}),
      load: async () => composeProfileExtensions([createEnterpriseExtension({ ...(modelUrl === undefined ? {} : { modelBaseUrl: modelUrl }), ...enterprise }), createEvidenceExtension()]),
      ...(identity === undefined ? {} : { identity }),
      ...(removesOldRecords ? { removal: async () => openRunRecordRemoval } : {}),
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
        ...env,
      },
      io: {
        openSourceGate,
        ...(registered === undefined ? { tasks: [] } : { startJobRunner: (_url, tasks) => (registered(tasks), Promise.resolve(undefined)) }),
        startupProblem: () => undefined,
        pingIntervalMs: 3_600_000,
        ...moreIo,
      },
    };
    const running = await rig.running(file, options);
    const live = () => running.app();

    const signedIn = async (cookie: string, userId: string): Promise<Session> => {
      // a person reads a source only with a grant, so each person who signs in holds one for every source
      await running.sql('INSERT INTO source_grants (user_id, source_id, granted_by) SELECT $1, id, $2 FROM sources ON CONFLICT DO NOTHING', [userId, SYSTEM_ACTOR_ID]);
      const answer = await live().inject({ url: '/v1/me', headers: { ...base, cookie } });
      expect(answer.statusCode, answer.body).toBe(200);
      expect(meResponseSchema.parse(answer.json()).principal.id).toBe(userId);
      const proof = answer.headers['x-neburyx-proof'];
      expect(proof, 'the answer gives the proof').toEqual(expect.stringMatching(/./));
      return { userId, cookie, proof: String(proof) };
    };

    /** Sends a person to the provider; gives what the application started, the address it sends the browser back to, and the presenting of it. */
    const returnedFromProvider = async (subject: string) => {
      const facts = await live().inject({ url: '/v1/auth/sign-in', headers: { ...base, 'x-neburyx-proof-request': '1' } });
      const headers = { ...base, origin: publicUrl, cookie: String(facts.headers['set-cookie']).split(';', 1)[0] ?? '', 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
      const started = await live().inject({ method: 'POST', url: '/v1/auth/oidc/login', headers, payload: {} });
      const answer = ssoLoginResponseSchema.parse(started.json());
      if (answer.outcome !== 'redirect') throw new Error(`the sign-in did not start: ${answer.outcome}`);
      const authorizationUrl = new URL(answer.authorizationUrl);
      const address = new URL(await testBrowser(idp().issuer).signIn(answer.authorizationUrl, subject));
      const present = () => live().inject({ url: `${address.pathname}${address.search}`, headers: { ...base, cookie: pairOf(started, 'nbx_oidc'), 'sec-fetch-site': 'cross-site' } });
      return { address, authorizationUrl, binding: pairOf(started, 'nbx_oidc'), headers, present };
    };

    const ssoSignIn = async (subject: string): Promise<Session> => {
      const answer = await (await returnedFromProvider(subject)).present();
      const cookie = pairOf(answer, 'nbx_session');
      expect(cookie, `${subject}: ${String(answer.headers['location'])}`).not.toBe('');
      const [user] = await running.sql('SELECT id FROM users WHERE issuer = $1 AND subject = $2', [idp().issuer, subject]);
      return signedIn(cookie, String(user?.['id']));
    };

    const accounts = new Map<string, Awaited<ReturnType<typeof running.account>>>();
    const localSignIn = async (login: string): Promise<Session> => {
      // one account for each name: a second sign-in is the same person's
      const account = accounts.get(login) ?? (await running.account(login));
      accounts.set(login, account);
      await account.forgetCode();
      const browser = await running.browser();
      const answer = await browser.mfa(await browser.login(login), codeOf(account.key));
      expect(answer.statusCode, answer.body).toBeLessThan(300);
      return signedIn(pairOf(answer, 'nbx_session'), account.id);
    };

    const callOn = (app: ReturnType<typeof live>, session: Session | undefined, sent: Sent) =>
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
    const call = (session: Session | undefined, sent: Sent) => callOn(live(), session, sent);

    /** The account the operator makes at the host with the command that asks for a name, a password and a code of the key it shows. */
    const makeBreakGlass = async (login: string, password = PASSWORD, args: readonly string[] = ['create']) => {
      const shown = (printed: string) => /secret=([A-Z2-7]+)/.exec(printed)?.[1] ?? '';
      const issued: { codes: string[]; values: { label: string; value: string }[] } = { codes: [], values: [] };
      const run = await running.commandAsking(
        (printed) => ({
          ask: (question) => {
            if (question.startsWith('Sign-in name')) return Promise.resolve(login);
            const code = codeOf(shown(printed()));
            issued.codes.push(code);
            return Promise.resolve(code);
          },
          askSecret: () => Promise.resolve(password),
        }),
        'break-glass',
        ...args,
      );
      expect([run.code, run.stderr]).toEqual([0, '']);
      const [user] = await running.sql('SELECT id FROM users WHERE break_glass');
      const id = String(user?.['id']);
      const key = shown(run.stdout);
      expect(key).not.toBe('');
      const signIn = async (): Promise<Session> => {
        const browser = await running.browser();
        const challenge = await browser.login(login, password);
        const code = codeAt(key, totpStepAt(new Date()) + 1);
        issued.codes.push(code);
        const answer = await browser.mfa(challenge, code);
        expect(answer.statusCode, answer.body).toBe(204);
        issued.values.push({ label: 'break-glass login challenge', value: challenge }, { label: 'break-glass pre-session cookie', value: browser.headers.cookie.split('=')[1] ?? '' }, { label: 'break-glass request proof', value: browser.headers['x-neburyx-proof'] });
        return signedIn(pairOf(answer, 'nbx_session'), id);
      };
      return { id, login, password, key, printed: run.stdout, issued, signIn };
    };

    let variants = 0;
    return {
      ...running,
      /** Starts again with this `links` block in place of the one installed, without a sign-in mode when `signIn` is false. */
      startWithLinks: (block: object, { env: more = {}, signIn = true }: { readonly env?: Readonly<Record<string, string>>; readonly signIn?: boolean } = {}) =>
        running.startWith(rig.mappingFile(`${name}-links-${(variants += 1)}`, { ...(signIn ? { auth } : {}), server: { public_url: publicUrl, ...(onLoopback ? {} : { trusted_proxies: ['127.0.0.1'] }) }, sources: [declared, ...moreSources], links: block }), more),
      get app() {
        return live();
      },
      /**
       * Writes the mapping file again with these declarations of the source, records its type rules with the command and starts the application again on it.
       * `beforeRestart` runs in between, while the application that is running still has the old file.
       */
      restartDeclaring: async (more: Declared, beforeRestart: () => Promise<void> = () => Promise.resolve()): Promise<void> => {
        const next = fileDeclaring(`${name}-declaring-${(variants += 1)}`, { ...declared, ...more });
        await recordRules(running.database.appUrl, next);
        await beforeRestart();
        await running.restart(next);
      },
      call,
      /** The authenticator key of each local account made to sign in here. */
      authenticatorKeys: (): readonly string[] => [...accounts.values()].map((account) => account.key),
      /** Another installation of this source with no sign-in mode, on a database of its own: its requests and its database. */
      startWithoutSignIn: async () => {
        const open = await rig.running(rig.mappingFile(`${name}-open-${(variants += 1)}`, { server: { public_url: publicUrl, ...(onLoopback ? {} : { trusted_proxies: ['127.0.0.1'] }) }, sources: [declared, ...moreSources] }), options);
        return { call: (sent: Sent) => callOn(open.app(), undefined, sent), sql: open.sql, tableContents: () => contentsOf(open) };
      },
      /** A second application over the same database, with these variables beside the installation's own; the answer sends a request to it. */
      startBeside: async (more: Readonly<Record<string, string>> = {}) => {
        const app = await running.beside(more);
        return (session: Session | undefined, sent: Sent) => callOn(app, session, sent);
      },
      issuer: provider?.issuer ?? '',
      stopProvider,
      makeBreakGlass,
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
      /** Every row of every table of every schema of the application's database but the audit events. */
      tables: async (): Promise<string> => asText(await heldTables(running)),
      /** As `tables`, by table, so that a caller can compare them one by one or leave one out. */
      tableContents: () => contentsOf(running),
    };
  };
}

/** Every table of the application's database with its rows, in one order. */
async function heldTables(running: Pick<Awaited<ReturnType<ReturnType<typeof useSignInRig>['running']>>, 'sql'>): Promise<readonly (readonly [string, unknown])[]> {
  const names = (await running.sql(`SELECT format('%I.%I', table_schema, table_name) AS name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog', 'information_schema') AND table_type = 'BASE TABLE' AND table_name !~ '^audit_events(_y[0-9]{4}m[0-9]{2})?$' ORDER BY 1`)).map((row) => String(row['name']));
  const held = await Promise.all(names.map((table) => running.sql(`SELECT * FROM ${table} t ORDER BY t::text`)));
  return names.map((table, index) => [table, held[index]] as const);
}

const contentsOf = async (running: Parameters<typeof heldTables>[0]): Promise<ReadonlyMap<string, string>> => new Map((await heldTables(running)).map(([name, held]) => [name, asText(held)]));

const asText = (value: unknown): string => JSON.stringify(value, (_key, held: unknown) => (isBytes(held) ? `bytes:${Buffer.from(held.data).toString('hex')}:${Buffer.from(held.data).toString('utf8')}` : held));

const isBytes = (value: unknown): value is { readonly type: 'Buffer'; readonly data: number[] } => typeof value === 'object' && value !== null && 'type' in value && value.type === 'Buffer' && 'data' in value && Array.isArray(value.data);

export type Installation = Awaited<ReturnType<ReturnType<typeof useInstallations>>>;
