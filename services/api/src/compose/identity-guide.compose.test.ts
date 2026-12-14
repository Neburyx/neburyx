import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorResponseSchema, localLoginResponseSchema, meResponseSchema, openedInviteSchema, openedLinkSchema, signInFactsSchema } from '@neburyx/contracts';
import { totpCode, totpStepAt } from '@neburyx/ee-auth/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { docker, dockerStream } from '../image/docker.js';
import { identityBlock } from '../testing/identity-guide.js';
import { planImages } from './image-plan.js';
import { maskSecrets, repository } from './stack.js';

const images = planImages(process.env, { image: 'neburyx-identity-guide-test', tag: `i-${randomBytes(3).toString('hex')}` });
const STACK_TEST_TIMEOUT_MS = 900_000;
const READY_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
const HOST_NAME = 'neburyx.example.test';
const PASSWORD = 'a synthetic phrase for the guide';

beforeAll(async () => {
  if (images.built) await dockerStream(['build', '-f', 'deploy/docker/Dockerfile', '-t', `${images.image}:${images.tag}`, '.'], repository);
});

afterAll(async () => {
  if (images.built) await docker(['rmi', '-f', `${images.image}:${images.tag}`]);
});

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address !== null ? resolve(address.port) : reject(new Error('no port'))));
    });
  });

interface Reply {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

interface Sent {
  readonly method?: 'POST';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

type Send = (path: string, sent?: Sent) => Promise<Reply>;

/** Speaks to the published port on loopback as a browser at `origin` would: its `Host`, and over TLS its name, checked against `ca`. */
function sender(origin: URL, port: number, ca?: Buffer): Send {
  return (path, { method, headers, body } = {}) =>
    new Promise((resolve, reject) => {
      const text = body === undefined ? undefined : JSON.stringify(body);
      const options = {
        host: '127.0.0.1',
        port,
        path,
        method: method ?? 'GET',
        headers: { host: origin.host, ...(text === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) }), ...headers },
        timeout: REQUEST_TIMEOUT_MS,
      };
      const sent = origin.protocol === 'https:' ? httpsRequest({ ...options, servername: origin.hostname, ...(ca === undefined ? {} : { ca }) }) : httpRequest(options);
      sent.on('response', (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      sent.on('timeout', () => sent.destroy(new Error(`no answer from ${path}`)));
      sent.on('error', reject);
      sent.end(text);
    });
}

const cookieOf = (reply: Reply, name: string): string => {
  const found = (reply.headers['set-cookie'] ?? []).map((cookie) => cookie.split(';')[0] ?? '').find((cookie) => cookie.startsWith(`${name}=`) && cookie.length > name.length + 1);
  if (found === undefined) throw new Error(`no ${name} cookie in an answer with status ${reply.status}`);
  return found;
};

function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

/** A folder like `deploy/compose` in a fresh checkout, with an operator's settings, in which the guide's commands run. */
class Operator {
  private readonly root = mkdtempSync(join(tmpdir(), 'identity-guide-'));
  readonly folder = join(this.root, 'compose');
  private readonly project = `neburyx-test-${randomBytes(4).toString('hex')}`;
  private readonly secrets: string[] = [randomBytes(12).toString('hex'), randomBytes(12).toString('hex'), randomBytes(12).toString('hex'), randomBytes(32).toString('base64')];

  constructor(settings: Readonly<Record<string, string>>) {
    const shipped = join(repository, 'deploy/compose');
    mkdirSync(join(this.folder, 'config'), { recursive: true });
    cpSync(join(shipped, 'compose.yaml'), join(this.folder, 'compose.yaml'));
    cpSync(join(shipped, 'initdb'), join(this.folder, 'initdb'), { recursive: true });
    chmodSync(this.folder, 0o755);
    chmodSync(join(this.folder, 'config'), 0o755);
    const [admin, migration, app, cursor] = this.secrets;
    this.write('.env', Object.entries({ NEBURYX_DB_ADMIN_PASSWORD: admin, NEBURYX_DB_MIGRATION_PASSWORD: migration, NEBURYX_DB_APP_PASSWORD: app, NEBURYX_CURSOR_KEY: cursor, NEBURYX_IMAGE: images.image, NEBURYX_TAG: images.tag, ...settings }).map(([name, value]) => `${name}=${value}`).join('\n') + '\n', 0o600);
  }

  write(file: string, text: string, mode = 0o644): void {
    const path = join(this.folder, file);
    writeFileSync(path, text);
    chmodSync(path, mode);
  }

  read(file: string): Buffer {
    return readFileSync(join(this.folder, file));
  }

  /** The mapping with no source, and the guide's sign-in blocks with the ports of this run. */
  writeMapping(block: string): void {
    this.write('config/neburyx.yaml', `sources: []\n${block}\n`);
  }

  private shell(script: string): Promise<{ readonly code: number; readonly output: string }> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(NEBURYX|COMPOSE)_/.test(name) || name === 'COMPOSE_BAKE'));
    return new Promise((resolve, reject) => {
      const child = spawn('bash', ['-euo', 'pipefail', '-c', script], { cwd: this.folder, env: { ...env, COMPOSE_PROJECT_NAME: this.project }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      child.once('error', reject);
      child.once('close', (code) => resolve({ code: code ?? 1, output }));
    });
  }

  /** Runs a command of the guide and returns what it printed; a failure shows the output and the logs with the secrets masked. */
  async run(script: string): Promise<string> {
    const result = await this.shell(script);
    if (result.code === 0) return result.output;
    const logs = await this.shell('docker compose logs --no-color --tail 40');
    throw new Error(maskSecrets(`the command ended with ${result.code}: ${script}\n${result.output}\n${logs.output}`, this.secrets));
  }

  async destroy(): Promise<void> {
    try {
      await this.shell('docker compose down -v --remove-orphans --timeout 5');
    } finally {
      rmSync(this.root, { recursive: true, force: true });
    }
  }
}

interface Joined {
  readonly id: string;
  readonly key: string;
  /** The code step last used, which is not taken again. */
  readonly step: number;
  readonly session: string;
}

type Role = 'administrator' | 'investigator' | 'viewer';

const JORDAN = { name: 'jordan.example', displayName: 'Jordan Example' };
const SAM = { name: 'sam.example', displayName: 'Sam Example' };
const ALEX = { name: 'alex.example', displayName: 'Alex Example' };

const forPerson = (command: string, person: typeof JORDAN, role: Role = 'administrator'): string =>
  command.replace(JORDAN.displayName, person.displayName).replace(JORDAN.name, person.name).replace('--role administrator', `--role ${role}`);

/** The sign-in of a person who has joined, as the sign-in page sends it: the password step, then the code step. */
async function signIn(send: Send, origin: URL, person: typeof JORDAN, code: () => string): Promise<Reply> {
  const before = await factsOf(send);
  const headers = proofHeaders(origin, before);
  const first = await send('/v1/auth/local/login', { method: 'POST', headers, body: { name: person.name, password: PASSWORD } });
  expect(first.status, first.body).toBe(200);
  return send('/v1/auth/local/mfa', { method: 'POST', headers, body: { challenge: localLoginResponseSchema.parse(JSON.parse(first.body)).challenge, code: code() } });
}

async function factsOf(send: Send): Promise<Reply> {
  return vi.waitFor(async () => {
    const reply = await send('/v1/auth/sign-in', { headers: { 'x-neburyx-proof-request': '1' } });
    expect(reply.status).toBe(200);
    return reply;
  }, { timeout: READY_TIMEOUT_MS, interval: 1_000 });
}

function proofHeaders(origin: URL, before: Reply): Readonly<Record<string, string>> {
  const cookie = cookieOf(before, origin.protocol === 'https:' ? '__Host-nbx_pre' : 'nbx_pre');
  return { origin: origin.origin, cookie, 'x-neburyx-proof': String(before.headers['x-neburyx-proof']) };
}

/** The invite, the join and the sign-in as the two pages of the web app send them, ending on the signed-in person's own request. */
async function joinAndSignIn(send: Send, origin: URL, link: string, person = JORDAN, invitedAs: Role = 'administrator'): Promise<Joined> {
  const invite = new URL(link);
  expect([invite.origin, invite.pathname]).toEqual([origin.origin, '/invite']);
  const token = new URLSearchParams(invite.hash.slice(1)).get('t') ?? '';
  expect(token).not.toBe('');

  const before = await factsOf(send);
  expect(signInFactsSchema.parse(JSON.parse(before.body))).toMatchObject({ identityMode: 'user_based', organization: 'Example Organization' });
  const https = origin.protocol === 'https:';
  const headers = proofHeaders(origin, before);
  const post = (path: string, body: unknown) => send(path, { method: 'POST', headers, body });

  const opened = await post('/v1/auth/local/links/redeem', { token });
  expect(opened.status, opened.body).toBe(200);
  const { authenticator, ticket, role } = openedInviteSchema.parse(JSON.parse(opened.body));
  expect(role).toBe(invitedAs);
  // one step for the join and the next for the sign-in: a code is taken once, and both are inside the window
  const step = totpStepAt(new Date());
  const joined = await post('/v1/auth/local/links/redeem', { token, password: PASSWORD, code: totpCode(fromBase32(authenticator.key), step), ticket });
  expect(joined.status, joined.body).toBeLessThan(300);
  expect((await post('/v1/auth/local/links/redeem', { token })).status, 'the link works once').toBe(404);

  let used = step + 1;
  const second = await signIn(send, origin, person, () => {
    used = Math.max(totpStepAt(new Date()), step + 1);
    return totpCode(fromBase32(authenticator.key), used);
  });
  expect(second.status, second.body).toBe(204);
  expectCookie(before, https ? '__Host-nbx_pre' : 'nbx_pre', https);
  expectCookie(second, https ? '__Host-nbx_session' : 'nbx_session', https);
  const session = cookieOf(second, https ? '__Host-nbx_session' : 'nbx_session');

  const me = await send('/v1/me', { headers: { cookie: session } });
  expect(me.status, me.body).toBe(200);
  expect(meResponseSchema.parse(JSON.parse(me.body))).toMatchObject({ identityMode: 'user_based', principal: { role: invitedAs, displayName: person.displayName } });
  expect((await send('/v1/me')).status, 'a request with no session').toBe(401);
  return { id: meResponseSchema.parse(JSON.parse(me.body)).principal.id, key: authenticator.key, step: used, session };
}

/** What a browser needs of a cookie, which the requests of this file would not: it reaches the application through the proxy with these attributes. */
function expectCookie(reply: Reply, name: string, https: boolean): void {
  const cookie = (reply.headers['set-cookie'] ?? []).find((found) => found.startsWith(`${name}=`)) ?? '';
  const attributes = cookie.split(';').slice(1).map((attribute) => attribute.trim().toLowerCase());
  expect(attributes, name).toEqual(expect.arrayContaining(['path=/', 'httponly', 'samesite=strict']));
  expect(attributes.includes('secure'), name).toBe(https);
  expect(attributes.filter((attribute) => attribute.startsWith('domain=')), name).toEqual([]);
}

const inviteLink = (output: string): string => {
  const link = output.split('\n').find((line) => line.includes('/invite#t='))?.trim();
  if (link === undefined) throw new Error('the invite command printed no link');
  return link;
};

/** The invite page's first request: what an invite link opens, without using it. */
async function opening(send: Send, origin: URL, link: string): Promise<Reply> {
  const headers = proofHeaders(origin, await factsOf(send));
  return send('/v1/auth/local/links/redeem', { method: 'POST', headers, body: { token: new URLSearchParams(new URL(link).hash.slice(1)).get('t') } });
}

const recoveryLink = (output: string, origin: URL): string => {
  const link = output.split('\n').find((line) => line.includes('/recover#t='))?.trim() ?? '';
  expect(link.startsWith(`${origin.origin}/recover#t=`), output).toBe(true);
  return link;
};

/** A new authenticator for an account, as the page of a recovery link will ask the server for it: the link, then the password and a code of the new key. */
async function replaceAuthenticator(send: Send, origin: URL, link: string): Promise<{ readonly key: string; readonly step: number }> {
  const headers = proofHeaders(origin, await factsOf(send));
  const post = (body: unknown) => send('/v1/auth/local/links/redeem', { method: 'POST', headers, body });
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get('t');
  const opened = openedLinkSchema.parse(JSON.parse((await post({ token })).body));
  if (opened.purpose !== 'mfa_reset') throw new Error(`a link for ${opened.purpose}`);
  const step = totpStepAt(new Date());
  const finished = await post({ token, currentPassword: PASSWORD, code: totpCode(fromBase32(opened.authenticator.key), step), ticket: opened.ticket });
  expect(finished.status, finished.body).toBeLessThan(300);
  return { key: opened.authenticator.key, step };
}

/** A command of the guide that the application refuses, with what it says. */
async function refusalOf(operator: Operator, command: string): Promise<string> {
  const failure = await operator.run(command).then(
    () => undefined,
    (error: unknown) => String(error),
  );
  if (failure === undefined) throw new Error(`the command was not refused: ${command}`);
  return failure;
}

const operators: Operator[] = [];

afterAll(async () => {
  for (const operator of operators) await operator.destroy();
});

describe('docs/identity.md over loopback', () => {
  it('turns sign-in on before the first start, invites the first Administrator, who joins and signs in', async () => {
    const port = await freePort();
    const origin = new URL(`http://localhost:${port}`);
    const operator = new Operator({ NEBURYX_PORT: String(port) });
    operators.push(operator);
    await operator.run(identityBlock('key'));
    operator.writeMapping(identityBlock('mapping-loopback').replace('http://localhost:8080', origin.origin));

    await operator.run(identityBlock('start'));
    const link = inviteLink(await operator.run(identityBlock('invite')));

    const send = sender(origin, port);
    const jordan = await joinAndSignIn(send, origin, link);
    const other = sender(new URL(`http://127.0.0.1:${port}`), port);
    expect((await other('/v1/auth/sign-in')).status, 'another name than the public address').toBe(403);

    // the accounts: the only Administrator stays, a second person is stopped, let back in, then given another role
    expect(await refusalOf(operator, identityBlock('disable'))).toContain('this is the last active Administrator');
    expect((await send('/v1/me', { headers: { cookie: jordan.session } })).status, 'after the refusal').toBe(200);
    const seen = inviteLink(await operator.run(forPerson(identityBlock('invite'), ALEX, 'investigator')));
    expect((await opening(send, origin, seen)).status, 'the invite before it is revoked').toBe(200);
    expect(await operator.run(forPerson(identityBlock('disable'), ALEX))).toMatch(/invite \S+ is revoked/);
    expect((await opening(send, origin, seen)).status, 'the invite once revoked').toBe(404);
    const alex = await joinAndSignIn(send, origin, inviteLink(await operator.run(forPerson(identityBlock('invite'), ALEX, 'investigator'))), ALEX, 'investigator');
    const asAlex = (session: string) => send('/v1/me', { headers: { cookie: session } });
    expect(await operator.run(forPerson(identityBlock('disable'), ALEX))).toMatch(/account \S+ is disabled/);
    expect((await asAlex(alex.session)).status, 'a sign-in of a disabled person').toBe(401);
    await operator.run(forPerson(identityBlock('enable'), ALEX));
    expect((await asAlex(alex.session)).status, 'enabling gives no sign-in back').toBe(401);
    await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThan(alex.step), { timeout: READY_TIMEOUT_MS * 2, interval: 1_000 });
    const back = await signIn(send, origin, ALEX, () => totpCode(fromBase32(alex.key), totpStepAt(new Date())));
    expect(back.status, back.body).toBe(204);
    const again = await asAlex(cookieOf(back, 'nbx_session'));
    expect(meResponseSchema.parse(JSON.parse(again.body)).principal.id, 'the same account').toBe(alex.id);

    const forgotten = recoveryLink(await operator.run(forPerson(identityBlock('recover-password'), ALEX)), origin);
    expect((await asAlex(cookieOf(back, 'nbx_session'))).status, 'a sign-in from before the recovery link').toBe(401);
    const offered = await opening(send, origin, forgotten);
    expect(openedLinkSchema.parse(JSON.parse(offered.body)).purpose, offered.body).toBe('password_reset');
    const last = totpStepAt(new Date());
    await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThan(last), { timeout: READY_TIMEOUT_MS * 2, interval: 1_000 });
    const unchanged = await signIn(send, origin, ALEX, () => totpCode(fromBase32(alex.key), totpStepAt(new Date())));
    expect(unchanged.status, 'the old factors until the link is used').toBe(204);

    await operator.run(forPerson(identityBlock('disable'), ALEX));
    // enabled again, so that the answer is about the link and not about a disabled account
    await operator.run(forPerson(identityBlock('enable'), ALEX));
    expect((await opening(send, origin, forgotten)).status, 'the recovery link after a disable').toBe(404);
    await operator.run(forPerson(identityBlock('disable'), ALEX));
    const viewer = await joinAndSignIn(send, origin, inviteLink(await operator.run(forPerson(identityBlock('invite'), ALEX, 'viewer'))), ALEX, 'viewer');
    expect(viewer.id, 'a new account').not.toBe(alex.id);

    // the key is lost: a code never used before is now refused, and the guide's way back ends signed in
    operator.write('source.env', operator.read('source.env').toString('utf8').replace(/^NEBURYX_TOTP_KEY=.*\n/m, ''), 0o600);
    await operator.run(identityBlock('key'));
    await operator.run(identityBlock('restart'));
    await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThan(jordan.step), { timeout: READY_TIMEOUT_MS * 2, interval: 1_000 });
    const refused = await signIn(send, origin, JORDAN, () => totpCode(fromBase32(jordan.key), totpStepAt(new Date())));
    expect(errorResponseSchema.parse(JSON.parse(refused.body)).error, refused.body).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'sign-in-failed' } });
    expect(refused.headers['set-cookie'] ?? []).not.toEqual(expect.arrayContaining([expect.stringMatching(/^nbx_session=[^;]+/)]));

    const replacement = inviteLink(await operator.run(forPerson(identityBlock('invite'), SAM)));
    await joinAndSignIn(send, origin, replacement, SAM);
    const meWith = (session: string) => send('/v1/me', { headers: { cookie: session } });
    expect((await meWith(jordan.session)).status, 'a sign-in from before the key was lost').toBe(200);
    // the link keeps the account: its authenticator is replaced with no use of the lost key
    const lost = recoveryLink(await operator.run(identityBlock('recover-authenticator')), origin);
    expect((await meWith(jordan.session)).status, 'that sign-in once a recovery link is issued').toBe(401);
    const replaced = await replaceAuthenticator(send, origin, lost);
    await vi.waitFor(() => expect(totpStepAt(new Date())).toBeGreaterThan(replaced.step), { timeout: READY_TIMEOUT_MS * 2, interval: 1_000 });
    const recovered = await signIn(send, origin, JORDAN, () => totpCode(fromBase32(replaced.key), totpStepAt(new Date())));
    expect(recovered.status, recovered.body).toBe(204);
    const session = cookieOf(recovered, 'nbx_session');
    expect(meResponseSchema.parse(JSON.parse((await meWith(session)).body)).principal.id, 'the same account').toBe(jordan.id);
    await operator.run(identityBlock('disable'));
    expect((await meWith(session)).status, 'the same sign-in once the account is disabled').toBe(401);
    await joinAndSignIn(send, origin, inviteLink(await operator.run(identityBlock('invite'))));
  }, STACK_TEST_TIMEOUT_MS);
});

describe('docs/identity.md with TLS at a reverse proxy', () => {
  it('makes the certificates, adds the proxy and signs the first Administrator in through it', async () => {
    const port = await freePort();
    const tlsPort = await freePort();
    const origin = new URL(`https://${HOST_NAME}:${tlsPort}`);
    const operator = new Operator({ NEBURYX_PORT: String(port), NEBURYX_TLS_PORT: String(tlsPort) });
    operators.push(operator);
    await operator.run(identityBlock('key'));
    await operator.run(identityBlock('tls-folder'));
    await operator.run(identityBlock('certificates'));
    operator.write('tls/nginx.conf', `${identityBlock('nginx')}\n`);
    operator.write('compose.tls.yaml', `${identityBlock('compose-tls')}\n`);
    await operator.run(identityBlock('compose-file'));
    operator.writeMapping(identityBlock('mapping-tls').replace(`https://${HOST_NAME}`, origin.origin));

    expect(await operator.run(identityBlock('services'))).toMatch(/^proxy$/m);
    await operator.run(identityBlock('start'));
    const link = inviteLink(await operator.run(identityBlock('invite')));

    const authority = operator.read('tls/ca.pem');
    const send = sender(origin, tlsPort, authority);
    await joinAndSignIn(send, origin, link);

    await expect(sender(origin, tlsPort)('/healthz'), 'the certificate is checked, not trusted by chance').rejects.toThrow(/certificate|issuer|self.signed/i);
    const elsewhere = sender(new URL(`https://elsewhere.example.test:${tlsPort}`), tlsPort, authority);
    await expect(elsewhere('/healthz'), 'the certificate is for one name').rejects.toThrow(/altnames|does not match/i);
    const beside = sender(new URL(`http://${origin.host}`), port);
    expect((await beside('/v1/auth/sign-in')).status, 'the application reached around the proxy').toBe(403);
    expect((await beside('/v1/auth/sign-in', { headers: { 'x-forwarded-proto': 'https' } })).status, 'a claim of TLS from an address that is not the proxy').toBe(403);
  }, STACK_TEST_TIMEOUT_MS);
});
