/**
 * What a compose test that signs people in shares: an operator's copy of the Compose folder in which commands run as
 * written, and the requests the sign-in pages send, over the published port.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localLoginResponseSchema, meResponseSchema, openedInviteSchema, signInFactsSchema } from '@neburyx/contracts';
import { totpCode, totpStepAt } from '@neburyx/ee-auth/testing';
import { expect, vi } from 'vitest';
import type { z } from 'zod';
import { maskSecrets, repository } from '../compose/stack.js';

export const READY_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
export const PASSWORD = 'a synthetic phrase for the guide';

export interface Reply {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

interface Sent {
  readonly method?: 'GET' | 'POST' | 'PUT';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: unknown;
}

export type Send = (path: string, sent?: Sent) => Promise<Reply>;

/** Speaks to the published port on loopback as a browser at `origin` would: its `Host`, and over TLS its name, checked against `ca`. */
export function sender(origin: URL, port: number, ca?: Buffer): Send {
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

export const cookieOf = (reply: Reply, name: string): string => {
  const found = (reply.headers['set-cookie'] ?? []).map((cookie) => cookie.split(';')[0] ?? '').find((cookie) => cookie.startsWith(`${name}=`) && cookie.length > name.length + 1);
  if (found === undefined) throw new Error(`no ${name} cookie in an answer with status ${reply.status}`);
  return found;
};

export function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

/** A folder like `deploy/compose` in a fresh checkout, with an operator's settings, in which commands run as they are written. */
export class Operator {
  private readonly root = mkdtempSync(join(tmpdir(), 'compose-operator-'));
  readonly folder = join(this.root, 'compose');
  private readonly project = `neburyx-test-${randomBytes(4).toString('hex')}`;
  private readonly secrets: string[] = [randomBytes(12).toString('hex'), randomBytes(12).toString('hex'), randomBytes(12).toString('hex'), randomBytes(32).toString('base64')];

  constructor(settings: Readonly<Record<string, string>>, otherSecrets: readonly string[] = []) {
    const shipped = join(repository, 'deploy/compose');
    mkdirSync(join(this.folder, 'config'), { recursive: true });
    cpSync(join(shipped, 'compose.yaml'), join(this.folder, 'compose.yaml'));
    cpSync(join(shipped, 'initdb'), join(this.folder, 'initdb'), { recursive: true });
    chmodSync(this.folder, 0o755);
    chmodSync(join(this.folder, 'config'), 0o755);
    const [admin, migration, app, cursor] = this.secrets;
    this.secrets.push(...otherSecrets);
    this.write('.env', Object.entries({ NEBURYX_DB_ADMIN_PASSWORD: admin, NEBURYX_DB_MIGRATION_PASSWORD: migration, NEBURYX_DB_APP_PASSWORD: app, NEBURYX_CURSOR_KEY: cursor, ...settings }).map(([name, value]) => `${name}=${value}`).join('\n') + '\n', 0o600);
  }

  write(file: string, text: string, mode = 0o644): void {
    const path = join(this.folder, file);
    writeFileSync(path, text);
    chmodSync(path, mode);
  }

  read(file: string): Buffer {
    return readFileSync(join(this.folder, file));
  }

  /** Changes one value of the settings file, the way an operator edits it. */
  set(name: string, value: string): void {
    const kept = this.read('.env').toString('utf8').split('\n').filter((line) => line !== '' && !line.startsWith(`${name}=`));
    this.write('.env', [...kept, `${name}=${value}`].join('\n') + '\n', 0o600);
  }

  /** A file of `deploy/compose` as this tree ships it, which an operator downloads over their own. */
  shipped(file: string): string {
    return readFileSync(join(repository, 'deploy/compose', file), 'utf8');
  }

  private shell(script: string): Promise<{ readonly code: number; readonly stdout: string; readonly output: string }> {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(NEBURYX|COMPOSE)_/.test(name) || name === 'COMPOSE_BAKE'));
    return new Promise((resolve, reject) => {
      const child = spawn('bash', ['-euo', 'pipefail', '-c', script], { cwd: this.folder, env: { ...env, COMPOSE_PROJECT_NAME: this.project }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let output = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
        output += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString('utf8')));
      child.once('error', reject);
      child.once('close', (code) => resolve({ code: code ?? 1, stdout, output }));
    });
  }

  private async succeeded(script: string): Promise<{ readonly stdout: string; readonly output: string }> {
    const result = await this.shell(script);
    if (result.code === 0) return result;
    const logs = await this.shell('docker compose logs --no-color --tail 40');
    throw new Error(maskSecrets(`the command ended with ${result.code}: ${script}\n${result.output}\n${logs.output}`, this.secrets));
  }

  /** Runs a command and returns what it printed, warnings included; a failure shows the output and the logs with the secrets masked. */
  async run(script: string): Promise<string> {
    return (await this.succeeded(script)).output;
  }

  /** The same, for a command whose standard output is the answer. */
  async answer(script: string): Promise<string> {
    return (await this.succeeded(script)).stdout.trim();
  }

  async destroy(): Promise<void> {
    try {
      await this.shell('docker compose --profile "*" down -v --remove-orphans --timeout 5');
    } finally {
      rmSync(this.root, { recursive: true, force: true });
    }
  }
}

export interface Joined {
  readonly id: string;
  readonly key: string;
  /** The code step last used, which is not taken again. */
  readonly step: number;
  readonly session: string;
}

export type Role = 'administrator' | 'investigator' | 'viewer';

export interface Person {
  readonly name: string;
  readonly displayName: string;
}

export async function factsOf(send: Send): Promise<Reply> {
  return vi.waitFor(async () => {
    const reply = await send('/v1/auth/sign-in', { headers: { 'x-neburyx-proof-request': '1' } });
    expect(reply.status).toBe(200);
    return reply;
  }, { timeout: READY_TIMEOUT_MS, interval: 1_000 });
}

export function proofHeaders(origin: URL, before: Reply): Readonly<Record<string, string>> {
  const cookie = cookieOf(before, origin.protocol === 'https:' ? '__Host-nbx_pre' : 'nbx_pre');
  return { origin: origin.origin, cookie, 'x-neburyx-proof': String(before.headers['x-neburyx-proof']) };
}

/** The sign-in of a person who has joined, as the sign-in page sends it: the password step, then the code step. */
export async function signIn(send: Send, origin: URL, person: Person, code: () => string): Promise<Reply> {
  const before = await factsOf(send);
  const headers = proofHeaders(origin, before);
  const first = await send('/v1/auth/local/login', { method: 'POST', headers, body: { name: person.name, password: PASSWORD } });
  expect(first.status, first.body).toBe(200);
  return send('/v1/auth/local/mfa', { method: 'POST', headers, body: { challenge: localLoginResponseSchema.parse(JSON.parse(first.body)).challenge, code: code() } });
}

/** What `/v1/me` must be read as: this release's shape, or for an image of an earlier one only what every release says. */
export type MeShape = z.ZodType<{ readonly principal: { readonly id: string } }>;

/** The invite, the join and the sign-in as the two pages of the web app send them, ending on the signed-in person's own request. */
export async function joinAndSignIn(send: Send, origin: URL, link: string, person: Person, invitedAs: Role, shape: MeShape = meResponseSchema): Promise<Joined> {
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
  expect(JSON.parse(me.body)).toMatchObject({ identityMode: 'user_based', principal: { role: invitedAs, displayName: person.displayName } });
  expect((await send('/v1/me')).status, 'a request with no session').toBe(401);
  return { id: shape.parse(JSON.parse(me.body)).principal.id, key: authenticator.key, step: used, session };
}

/** What a browser needs of a cookie, which these requests would not: it reaches the application through the proxy with these attributes. */
function expectCookie(reply: Reply, name: string, https: boolean): void {
  const cookie = (reply.headers['set-cookie'] ?? []).find((found) => found.startsWith(`${name}=`)) ?? '';
  const attributes = cookie.split(';').slice(1).map((attribute) => attribute.trim().toLowerCase());
  expect(attributes, name).toEqual(expect.arrayContaining(['path=/', 'httponly', 'samesite=strict']));
  expect(attributes.includes('secure'), name).toBe(https);
  expect(attributes.filter((attribute) => attribute.startsWith('domain=')), name).toEqual([]);
}

export const inviteLink = (output: string): string => {
  const link = output.split('\n').find((line) => line.includes('/invite#t='))?.trim();
  if (link === undefined) throw new Error('the invite command printed no link');
  return link;
};
