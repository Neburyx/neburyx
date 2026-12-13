import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { exportJWK, generateKeyPair, type JWK } from 'jose';
import Provider, { type Configuration } from 'oidc-provider';
import { spoil, type Fault } from './faults.js';
import { signedOutPage, signInPage, signOutPage } from './pages.js';
import { TEST_USERS, type TestUser } from './users.js';

export interface TestIdpOptions {
  /** 0, the default, takes a free port. */
  readonly port?: number;
  readonly redirectUris: readonly string[];
  readonly postLogoutRedirectUris?: readonly string[];
  /** People beside the standard ones. */
  readonly extraUsers?: readonly TestUser[];
}

export interface TestIdp {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly users: readonly TestUser[];
  /** Spoils the next token response in this one way. */
  failNext(fault: Fault): void;
  stop(): Promise<void>;
}

export const CLIENT_ID = 'neburyx-test';
export const CLIENT_SECRET = 'neburyx-test-client-secret';

const HOST = '127.0.0.1';
const SCOPES = 'openid profile email';
const FORM_LIMIT = 4096;

/** Undefined past the limit. The body is still read to its end, so that the refusal reaches the sender. */
async function formOf(request: IncomingMessage): Promise<URLSearchParams | undefined> {
  let text = '';
  let length = 0;
  for await (const chunk of request) {
    const part = String(chunk);
    length += part.length;
    if (length <= FORM_LIMIT) text += part;
  }
  return length > FORM_LIMIT ? undefined : new URLSearchParams(text);
}

const hasIdToken = (body: unknown): body is { id_token: string } => typeof body === 'object' && body !== null && 'id_token' in body && typeof body.id_token === 'string';

function chosenIn(form: URLSearchParams, users: readonly TestUser[]): { readonly user: TestUser } | { readonly cancelled: true } | undefined {
  const entries = [...form];
  const [name, value] = entries[0] ?? [];
  if (entries.length !== 1) return undefined;
  if (name === 'cancel' && value === 'yes') return { cancelled: true };
  const user = name === 'user' ? users.find((candidate) => candidate.subject === value) : undefined;
  return user === undefined ? undefined : { user };
}

function html(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(body);
}

const usersOf = (options: TestIdpOptions): readonly TestUser[] => [...TEST_USERS, ...(options.extraUsers ?? [])];

function configurationFor(options: TestIdpOptions, key: JWK): Configuration {
  const users = usersOf(options);
  // only a claim the configuration names is given
  const released = [...new Set(users.flatMap((user) => Object.keys(user.claims ?? {})))];
  if (options.redirectUris.length === 0) throw new Error('at least one redirect address is needed');
  for (const address of [...options.redirectUris, ...(options.postLogoutRedirectUris ?? [])]) {
    const protocol = URL.parse(address)?.protocol;
    if ((protocol !== 'http:' && protocol !== 'https:') || address.includes('#')) throw new Error('a redirect address must be an http or https address with no fragment');
  }
  return {
    clients: [
      {
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uris: [...options.redirectUris],
        post_logout_redirect_uris: [...(options.postLogoutRedirectUris ?? [])],
        grant_types: ['authorization_code'],
        response_types: ['code'],
      },
    ],
    jwks: { keys: [key] },
    cookies: { keys: [randomBytes(32).toString('hex')] },
    claims: { openid: ['sub'], profile: ['name', 'groups', ...released], email: ['email', 'email_verified'] },
    // the product reads the person from the ID token, so their claims go into it
    conformIdTokenClaims: false,
    pkce: { required: () => true },
    ttl: { AccessToken: 600, AuthorizationCode: 60, Grant: 3600, IdToken: 600, Interaction: 600, Session: 3600 },
    findAccount: (_context, subject) => {
      const user = users.find((candidate) => candidate.subject === subject);
      if (user === undefined) return undefined;
      return { accountId: subject, claims: () => ({ sub: subject, name: user.name, email: user.email, email_verified: true, groups: [...user.groups], ...user.claims }) };
    },
    loadExistingGrant: async (context) => {
      const { client, session } = context.oidc;
      if (client === undefined || session?.accountId === undefined) return undefined;
      const grant = new context.oidc.provider.Grant({ clientId: client.clientId, accountId: session.accountId });
      grant.addOIDCScope(SCOPES);
      await grant.save();
      return grant;
    },
    interactions: { url: (_context, interaction) => `/interaction/${interaction.uid}` },
    features: {
      devInteractions: { enabled: false },
      rpInitiatedLogout: {
        enabled: true,
        logoutSource: (context, form) => {
          context.body = signOutPage(form);
        },
        postLogoutSuccessSource: (context) => {
          context.body = signedOutPage();
        },
      },
    },
  };
}

export async function startTestIdp(options: TestIdpOptions): Promise<TestIdp> {
  const { privateKey } = await generateKeyPair('RS256', { extractable: true });
  const key = { ...(await exportJWK(privateKey)), kid: randomBytes(8).toString('hex'), alg: 'RS256', use: 'sig' };
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, HOST, resolve);
  });
  let provider: Provider;
  let issuer: string;
  try {
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('the provider has no port');
    issuer = `http://${HOST}:${address.port}`;
    provider = new Provider(issuer, configurationFor(options, key));
  } catch (error) {
    await new Promise((resolve) => server.close(resolve));
    throw error;
  }
  let fault: Fault | undefined;

  provider.use(async (context, next) => {
    await next();
    if (context.path !== '/token' || fault === undefined) return;
    const body: unknown = context.body;
    if (!hasIdToken(body)) return;
    const chosen = fault;
    fault = undefined;
    if (chosen === 'silent-token') context.respond = false;
    else context.body = { ...body, id_token: await spoil(body.id_token, chosen, key) };
  });

  const interaction = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (request.method !== 'GET' && request.method !== 'POST') return html(response, 405, '<p>Not allowed.</p>');
    const details = await provider.interactionDetails(request, response);
    if (request.method === 'GET') return html(response, 200, signInPage(`/interaction/${details.uid}`, usersOf(options)));
    const form = await formOf(request);
    const chosen = form && chosenIn(form, usersOf(options));
    if (chosen === undefined) return html(response, 400, '<p>That was not a choice from the list.</p>');
    const result = 'user' in chosen ? { login: { accountId: chosen.user.subject } } : { error: 'access_denied', error_description: 'the person cancelled' };
    await provider.interactionFinished(request, response, result, { mergeWithLastSubmission: false });
  };

  const oidc = provider.callback();
  server.on('request', (request: IncomingMessage, response: ServerResponse) => {
    if (!request.url?.startsWith('/interaction/')) return void oidc(request, response);
    interaction(request, response).catch(() => html(response, 400, '<p>This sign-in has ended. Start again from the application.</p>'));
  });

  return {
    issuer,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    users: usersOf(options),
    failNext: (chosen) => {
      fault = chosen;
    },
    stop: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
