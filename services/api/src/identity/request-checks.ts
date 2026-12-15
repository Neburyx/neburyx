import { ANONYMOUS_ACTOR_ID, type AuditSink, type CheckedRequest, type RequestGuard, type SignInCookie } from '@neburyx/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../errors.js';
import type { ServerSettings } from './server-settings.js';
import { transportOf, type Transport } from './transport.js';

const ACCESS_DENIED_ACTION = 'access.denied';
/** A header another origin cannot send without a preflight this application never allows. */
const PROOF_REQUEST_HEADER = 'x-neburyx-proof-request';
export const PROOF_HEADER = 'x-neburyx-proof';
const FRAME_POLICY = "frame-ancestors 'none'";
const HSTS = 'max-age=31536000';
const FIXED_HEADERS: readonly (readonly [string, string])[] = [
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'no-referrer'],
  ['X-Frame-Options', 'DENY'],
];

/** What the application does with every request where a sign-in mode is set. */
export interface RequestIdentity {
  /** Adds the headers of an installation with sign-in; called again when the answer is sent, so that nothing weaker stays. */
  readonly setHeaders: (request: FastifyRequest, reply: FastifyReply) => void;
  /** The same headers as lines of a response the server writes itself, before a request could be read. */
  readonly rawHeaderLines: string;
  /** Refuses, before anyone is resolved, a request over a connection or without the proofs it needs. */
  readonly check: (request: FastifyRequest) => Promise<void>;
  /** Absent when it cannot be told. */
  readonly clientAddress: (request: FastifyRequest) => string | undefined;
  readonly accepted: (request: FastifyRequest) => Promise<void>;
  readonly navigationAllowed: (request: FastifyRequest) => boolean;
  readonly sessionProof: (request: FastifyRequest) => string | undefined;
  /** For a request of the sign-in facts: the pre-session proof and cookie, when the application's own page asks. */
  readonly preSession: (request: FastifyRequest) => { readonly cookie: SignInCookie | undefined; readonly proof: string } | undefined;
}

/** By the request's text and by the matched route's: an unknown path has only the first, a percent-encoded one names `/v1` only in the second. */
function isApiAnswer(request: FastifyRequest): boolean {
  return [request.url.split('?')[0], request.routeOptions?.url].some((path) => path === '/v1' || path?.startsWith('/v1/') === true);
}

export function createRequestIdentity({ settings, guard, audit }: { readonly settings: ServerSettings; readonly guard: RequestGuard; readonly audit: AuditSink }): RequestIdentity {
  const transports = new WeakMap<FastifyRequest, Transport>();
  const origin = settings.publicAddress?.origin;

  const transport = (request: FastifyRequest): Transport => {
    let found = transports.get(request);
    if (found === undefined) {
      const { socket, headers } = request.raw;
      found = transportOf({ peerAddress: socket.remoteAddress, tls: 'encrypted' in socket, host: headers.host, forwardedProto: headers['x-forwarded-proto'], forwardedFor: headers['x-forwarded-for'] }, settings);
      transports.set(request, found);
    }
    return found;
  };

  const facts = (request: FastifyRequest): CheckedRequest => ({
    method: request.method,
    cookie: request.headers.cookie,
    origin: request.headers.origin,
    fetchSite: request.headers['sec-fetch-site'],
    proof: request.headers[PROOF_HEADER],
    host: request.headers.host,
    secure: transport(request).acceptable,
  });

  const refuse = async (request: FastifyRequest): Promise<never> => {
    // the refusal stands whether or not it could be recorded
    await audit.record({ actorId: ANONYMOUS_ACTOR_ID, actorRole: null, action: ACCESS_DENIED_ACTION, result: 'denied', traceId: request.id }).catch(() => undefined);
    throw new AppError('ACCESS_DENIED');
  };

  return {
    setHeaders(request, reply) {
      for (const [name, value] of FIXED_HEADERS) void reply.header(name, value);
      const policy = reply.getHeader('content-security-policy');
      const policies = [policy].flat().filter((entry) => typeof entry === 'string');
      if (!policies.some((entry) => entry.includes(FRAME_POLICY))) void reply.header('content-security-policy', policies.length === 0 ? FRAME_POLICY : [...policies, FRAME_POLICY]);
      if (isApiAnswer(request)) void reply.header('Cache-Control', 'no-store');
      if (settings.publicAddress?.https === true && transport(request).acceptable) void reply.header('Strict-Transport-Security', HSTS);
    },

    rawHeaderLines: [...FIXED_HEADERS, ['Content-Security-Policy', FRAME_POLICY], ['Cache-Control', 'no-store']].map(([name, value]) => `${name}: ${value}\r\n`).join(''),

    async check(request) {
      if (request.is404) return;
      await request.routeOptions.config.refuseFirst?.(request);
      const { permission, signIn, navigation, changesOnRead } = request.routeOptions.config;
      if (permission === 'public' && signIn !== true) return;
      const asked = facts(request);
      if (!asked.secure) return refuse(request);
      if (navigation === true) return;
      if (permission === 'principal') {
        if (!guard.allows(asked, 'session', changesOnRead === true)) return refuse(request);
      } else if (request.method === 'POST' && !guard.allows(asked, 'preSession', false)) {
        return refuse(request);
      }
    },

    clientAddress: (request) => transport(request).clientAddress,
    accepted: (request) => guard.accepted(facts(request)),
    navigationAllowed: (request) => guard.allowsNavigation(facts(request)),
    sessionProof: (request) => guard.sessionProof(request.headers.cookie),

    preSession(request) {
      const { origin: from, cookie } = request.headers;
      const site = request.headers['sec-fetch-site'];
      if (request.headers[PROOF_REQUEST_HEADER] !== '1') return undefined;
      if ((from !== undefined && from !== origin) || (site !== undefined && site !== 'same-origin')) return undefined;
      return guard.preSession(cookie);
    },
  };
}
