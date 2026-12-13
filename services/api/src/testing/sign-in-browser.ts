/** A browser of the tests that accept invites and sign in: the pre-session value and its proof, and the two steps of an invite link. */
import { localLoginResponseSchema, openedInviteSchema } from '@neburyx/contracts';
import { totpCode, totpStepAt } from '@neburyx/ee-auth/testing';
import type { FastifyInstance } from 'fastify';

/** What the tests read of an answer. */
export interface Answer {
  readonly statusCode: number;
  readonly headers: Record<string, unknown>;
  readonly body: string;
  readonly json: () => unknown;
}

export const PUBLIC_ORIGIN = 'http://localhost:8080';
export const HOST = 'localhost:8080';
const PASSWORD = 'a synthetic phrase of some length';

/** The code an authenticator holding this key shows now. */
export function codeOf(key: string): string {
  const bits = [...key].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return totpCode(Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2))), totpStepAt(new Date()));
}

/** A browser that has asked for the sign-in facts, so it holds the pre-session cookie and its proof. */
export interface SignInBrowser {
  readonly post: (url: string, payload: object) => Promise<Answer>;
  readonly login: (name: string, password?: string) => Promise<Answer>;
  readonly challengeFor: (name: string, password?: string) => Promise<string>;
  readonly mfa: (challenge: string, code: string) => Promise<Answer>;
}

export async function signInBrowser(app: FastifyInstance): Promise<SignInBrowser> {
  const facts = await app.inject({ url: '/v1/auth/sign-in', headers: { host: HOST, 'x-neburyx-proof-request': '1' } });
  const headers = { host: HOST, origin: PUBLIC_ORIGIN, cookie: String(facts.headers['set-cookie']).split(';')[0] ?? '', 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
  const post = async (url: string, payload: object): Promise<Answer> => app.inject({ method: 'POST', url, headers, payload });
  return {
    post,
    login: (name: string, password = PASSWORD) => post('/v1/auth/local/login', { name, password }),
    challengeFor: async (name: string, password = PASSWORD): Promise<string> => localLoginResponseSchema.parse((await post('/v1/auth/local/login', { name, password })).json()).challenge,
    mfa: (challenge: string, code: string) => post('/v1/auth/local/mfa', { challenge, code }),
  };
}

/** Opens an invite link and gives what finishes it, so that the finish can be sent while something else is under way. */
export async function openInviteLink(app: FastifyInstance, token: string): Promise<{ readonly key: string; readonly finish: () => Promise<Answer> }> {
  const { post } = await signInBrowser(app);
  const opened = openedInviteSchema.parse((await post('/v1/auth/local/links/redeem', { token })).json());
  const { key } = opened.authenticator;
  return { key, finish: () => post('/v1/auth/local/links/redeem', { token, password: PASSWORD, code: codeOf(key), ticket: opened.ticket }) };
}
