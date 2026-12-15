import { parseExtensionRefusal, type ProfileExtension, type SignInCookie, type SignInRequest, type SignInRoute } from '@neburyx/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '../errors.js';
import { principalOf } from '../identity/request-principal.js';
import { isRoutePermission } from '../permissions.js';
import { detailsOfRefusal } from './mount.js';

/** Fixed segments only: a parameter or a wildcard would take paths the application or another route owns. */
const SIGN_IN_PATH = /^\/v1\/auth(\/[a-z0-9][a-z0-9-]*)+$/;
/** The one call of the sign-in code outside that prefix: a person changes their own password, so it needs their session and answers with a cookie. */
const isPasswordChange = ({ method, url, permission }: SignInRoute): boolean => url === '/v1/me/password' && method === 'POST' && permission === 'principal';

const MAX_COOKIE_VALUE = 4096;
const MAX_COOKIE_AGE_SECONDS = 400 * 24 * 60 * 60;
const MAX_REDIRECT = 8192;

// the characters RFC 6265 allows in each part, so nothing can end the part and add an attribute or a header
const cookieSchema = z
  .strictObject({
    name: z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/),
    value: z.string().max(MAX_COOKIE_VALUE).regex(/^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/),
    path: z.string().regex(/^\/[\x21-\x3A\x3C-\x7E]{0,1023}$/),
    maxAgeSeconds: z.number().int().min(0).max(MAX_COOKIE_AGE_SECONDS).optional(),
    httpOnly: z.boolean(),
    secure: z.boolean(),
    sameSite: z.enum(['strict', 'lax', 'none']),
  })
  .refine((cookie) => cookie.sameSite !== 'none' || cookie.secure);

/** Printable ASCII with no backslash, which browsers read as a slash; a path may not start with two slashes, which names another host. */
function isRedirectTarget(target: string): boolean {
  if (target.length > MAX_REDIRECT || !/^[\x21-\x5B\x5D-\x7E]+$/.test(target)) return false;
  if (target.startsWith('/')) return !target.startsWith('//');
  return /^https?:\/\/[^/]/i.test(target) && URL.canParse(target);
}

const answerSchema = z.strictObject({
  status: z.number().int().optional(),
  body: z.unknown().optional(),
  cookies: z.array(cookieSchema).optional(),
  redirect: z.string().refine(isRedirectTarget).optional(),
});

interface CheckedAnswer {
  readonly status: number;
  readonly body: unknown;
  readonly cookies: readonly SignInCookie[];
  readonly redirect: string | undefined;
}

/** The whole answer, or nothing: no header is set from an answer that fails anywhere. */
function checkAnswer(route: SignInRoute, answer: unknown): CheckedAnswer | undefined {
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success) return undefined;
  const { cookies = [], redirect } = parsed.data;
  let { body } = parsed.data;
  const status = parsed.data.status ?? (redirect !== undefined ? 303 : body === undefined ? 204 : 200);
  if (redirect !== undefined) {
    if (body !== undefined || (status !== 302 && status !== 303)) return undefined;
  } else {
    if (![200, 201, 202, 204].includes(status) || (status === 204 && body !== undefined)) return undefined;
    if (body !== undefined) {
      const checked = route.responseSchema?.safeParse(body);
      if (checked?.success !== true) return undefined;
      body = checked.data;
    }
  }
  return { status, body, cookies, redirect };
}

export function serialized(cookie: SignInCookie): string {
  const sameSite = { strict: 'Strict', lax: 'Lax', none: 'None' }[cookie.sameSite];
  return [
    `${cookie.name}=${cookie.value}`,
    `Path=${cookie.path}`,
    ...(cookie.maxAgeSeconds === undefined ? [] : [`Max-Age=${cookie.maxAgeSeconds}`]),
    ...(cookie.httpOnly ? ['HttpOnly'] : []),
    ...(cookie.secure ? ['Secure'] : []),
    `SameSite=${sameSite}`,
  ].join('; ');
}

function checked(schema: SignInRoute['query'], value: unknown): unknown {
  if (schema === undefined) return undefined;
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  return parsed.data;
}

/** What a route that did not answer is told: its refusal, or an internal error that says nothing. */
function refusalError(error: unknown, extensionName: string, request: FastifyRequest): AppError {
  const refusal = parseExtensionRefusal(error);
  if (refusal === undefined) {
    // nothing of the error is logged: it may quote a credential
    request.log.error({ event: 'extension.handler_failed', extension: extensionName }, 'an extension handler failed');
    return new AppError('INTERNAL_ERROR');
  }
  if ('audited' in refusal && !refusal.audited) request.log.warn({ event: 'extension.audit_failed', extension: extensionName }, 'the audit event of a refusal could not be written');
  if (refusal.code === 'SOURCE_UNAVAILABLE') return new AppError(refusal.code, detailsOfRefusal(refusal), refusal.reason);
  return new AppError(refusal.code, detailsOfRefusal(refusal));
}

async function answerOf(route: SignInRoute, extensionName: string, request: FastifyRequest, input: SignInRequest): Promise<CheckedAnswer> {
  let answer: unknown;
  try {
    answer = await route.handler(input);
  } catch (error) {
    throw refusalError(error, extensionName, request);
  }
  const whole = checkAnswer(route, answer);
  if (whole === undefined) {
    request.log.error({ event: 'extension.reply_invalid', extension: extensionName }, 'an extension reply did not match its schema');
    throw new AppError('INTERNAL_ERROR');
  }
  return whole;
}

function send(reply: FastifyReply, answer: CheckedAnswer): FastifyReply {
  if (answer.cookies.length > 0) reply.header('Set-Cookie', answer.cookies.map(serialized));
  reply.code(answer.status);
  if (answer.redirect !== undefined) reply.header('Location', answer.redirect);
  return reply.send(answer.body);
}

/** Throws, so the application does not start, for a route an extension loaded around the type check could declare wrongly; a method and path another route has is refused by the router. */
export function mountSignInRoutes(app: FastifyInstance, extension: ProfileExtension, clientAddress: (request: FastifyRequest) => string | undefined = (request) => request.ip, signalOf?: (request: FastifyRequest) => AbortSignal): void {
  for (const route of extension.signInRoutes ?? []) {
    const named = `the sign-in route ${String(route.method)} ${String(route.url)}`;
    if (route.method !== 'GET' && route.method !== 'POST') throw new Error(`${named} has a method other than GET or POST`);
    if (!SIGN_IN_PATH.test(route.url) && !isPasswordChange(route)) throw new Error(`${named} is not a fixed path under /v1/auth/`);
    if (!isRoutePermission(route.permission)) throw new Error(`${named} declares no known permission`);
    if ((route.method === 'POST') !== (route.requestSchema !== undefined)) throw new Error(`${named} ${route.method === 'POST' ? 'has no request schema' : 'has a request schema but is not a POST'}`);
    if (route.bodyLimit !== undefined && !(Number.isSafeInteger(route.bodyLimit) && route.bodyLimit > 0)) throw new Error(`${named} declares a body limit that is not a positive whole number`);
    app.route({
      method: route.method,
      url: route.url,
      exposeHeadRoute: false,
      ...(route.bodyLimit === undefined ? {} : { bodyLimit: route.bodyLimit }),
      config: {
        permission: route.permission,
        signIn: true,
        ...(route.withoutRole === true ? { withoutRole: true as const } : {}),
        // run by the request checks, ahead of the proof and before Fastify reads the body
        ...(route.refuseFirst === undefined
          ? {}
          : {
              refuseFirst: async (request: FastifyRequest) => {
                const address = clientAddress(request);
                await route.refuseFirst?.({ ...(address === undefined ? {} : { clientAddress: address }), traceId: request.id }).catch((error: unknown) => {
                  throw refusalError(error, extension.name, request);
                });
              },
            }),
      },
      handler: async (request, reply) => {
        const address = clientAddress(request);
        const query = checked(route.query, request.query);
        const body = checked(route.requestSchema, request.body);
        const input: SignInRequest = {
          method: route.method,
          headers: { ...request.headers },
          ...(address === undefined ? {} : { clientAddress: address }),
          traceId: request.id,
          ...(signalOf === undefined ? {} : { signal: signalOf(request) }),
          ...(query === undefined ? {} : { query }),
          ...(body === undefined ? {} : { body }),
          ...(route.permission === 'principal' ? { principal: principalOf(request) } : {}),
        };
        return send(reply, await answerOf(route, extension.name, request, input));
      },
    });
  }
}
