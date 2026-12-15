import { randomBytes, randomUUID } from 'node:crypto';
import { GenericContainer, Wait } from 'testcontainers';
import { startWithRetry } from '@neburyx/test-containers';
import { expect } from 'vitest';

const KEYCLOAK_IMAGE = 'quay.io/keycloak/keycloak:26.8.2@sha256:8671e6d0c04be1cbad611282a4f01180c548af08a2b028686b00245e90c24406';
const PORT = 8080;
const SECURE_PORT = 8443;
/** What a request of a test to the provider may take. */
export const DEADLINE_MS = 30_000;
const STARTUP_TIMEOUT_MS = 300_000;
const MAX_HOPS = 10;

/** Made for each run: nothing of the provider's is written in a file. */
const secret = (): string => randomBytes(24).toString('base64url');

export interface KeycloakClient {
  readonly clientId: string;
  readonly clientSecret: string;
}

export interface KeycloakUser {
  /** The subject the provider puts in the person's ID token. */
  readonly id: string;
  readonly username: string;
  readonly password: string;
  readonly groups: readonly string[];
}

export interface KeycloakRealm {
  readonly name: string;
  readonly clients: readonly KeycloakClient[];
  readonly users: readonly KeycloakUser[];
}

export const keycloakClient = (clientId: string): KeycloakClient => ({ clientId, clientSecret: secret() });

export const keycloakUser = (username: string, ...groups: readonly string[]): KeycloakUser => ({ id: randomUUID(), username, password: secret(), groups });

/** The realm as Keycloak imports it: each client takes the same return addresses and puts the person's groups, by name, in the ID token. */
function imported(realm: KeycloakRealm, redirectUri: string, postLogoutRedirectUri: string): string {
  return JSON.stringify({
    realm: realm.name,
    enabled: true,
    sslRequired: 'none',
    groups: [...new Set(realm.users.flatMap((user) => user.groups))].map((name) => ({ name })),
    users: realm.users.map(({ id, username, password, groups }) => ({
      id,
      username,
      enabled: true,
      // without these the provider asks the person to complete their profile before it sends them back
      email: `${username}@example.test`,
      emailVerified: true,
      firstName: username,
      lastName: 'Synthetic',
      credentials: [{ type: 'password', value: password, temporary: false }],
      groups: groups.map((name) => `/${name}`),
    })),
    clients: realm.clients.map(({ clientId, clientSecret }) => ({
      clientId,
      secret: clientSecret,
      enabled: true,
      protocol: 'openid-connect',
      publicClient: false,
      standardFlowEnabled: true,
      directAccessGrantsEnabled: false,
      redirectUris: [redirectUri],
      attributes: { 'post.logout.redirect.uris': postLogoutRedirectUri },
      protocolMappers: [
        {
          name: 'groups',
          protocol: 'openid-connect',
          protocolMapper: 'oidc-group-membership-mapper',
          config: { 'claim.name': 'groups', 'full.path': 'false', 'id.token.claim': 'true', 'access.token.claim': 'false', 'userinfo.token.claim': 'false' },
        },
      ],
    })),
  });
}

/** A Keycloak of its own, in development mode on this machine, holding the realms given: over http, or over https with the certificate and key given. */
export async function startKeycloak(
  realms: readonly KeycloakRealm[],
  { redirectUri, postLogoutRedirectUri, certificate }: { readonly redirectUri: string; readonly postLogoutRedirectUri: string; readonly certificate?: { readonly chain: string; readonly key: string } },
) {
  const last = realms.at(-1);
  if (last === undefined) throw new Error('a Keycloak is started with at least one realm');
  const port = certificate === undefined ? PORT : SECURE_PORT;
  const wait = Wait.forHttp(`/realms/${last.name}/.well-known/openid-configuration`, port).forStatusCode(200);
  const container = await startWithRetry((labels) => {
    const files = realms.map((realm) => ({ content: imported(realm, redirectUri, postLogoutRedirectUri), target: `/opt/keycloak/data/import/${realm.name}-realm.json` }));
    const secured =
      certificate === undefined
        ? []
        : [
            // copied files belong to root and the provider runs as another user: the key is one made for this run, and lives in the container and a folder the test removes
            { content: certificate.chain, target: '/opt/keycloak/conf/server.pem', mode: 0o644 },
            { content: certificate.key, target: '/opt/keycloak/conf/server.key', mode: 0o644 },
          ];
    return new GenericContainer(KEYCLOAK_IMAGE)
      .withCommand(['start-dev', '--import-realm', ...(certificate === undefined ? [] : ['--https-certificate-file=/opt/keycloak/conf/server.pem', '--https-certificate-key-file=/opt/keycloak/conf/server.key'])])
      .withCopyContentToContainer([...files, ...secured])
      .withExposedPorts(port)
      // the check of the start-up is not the test: it only waits for an answer, from a server whose certificate it was not given
      .withWaitStrategy(certificate === undefined ? wait : wait.usingTls().allowInsecure())
      .withStartupTimeout(STARTUP_TIMEOUT_MS)
      .withLabels(labels)
      .start();
  });
  const origin = `${certificate === undefined ? 'http' : 'https'}://${container.getHost()}:${container.getMappedPort(port)}`;
  return { issuer: (realm: KeycloakRealm) => `${origin}/realms/${realm.name}`, stop: async () => void (await container.stop()) };
}

const unescaped = (text: string): string => text.replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

const attribute = (tag: string, name: string): string | undefined => {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  return found === undefined ? undefined : unescaped(found);
};

/** The one form of a page of the provider: where it is sent and the named fields it already holds. */
function formOf(page: string): { readonly action: string; readonly fields: Record<string, string> } {
  const form = /<form\b[^>]*>[\s\S]*?<\/form>/.exec(page)?.[0];
  const action = form === undefined ? undefined : attribute(/<form\b[^>]*>/.exec(form)?.[0] ?? '', 'action');
  if (form === undefined || action === undefined) throw new Error('the page of the provider has no form');
  const fields = [...form.matchAll(/<input\b[^>]*>/g)].flatMap(([tag]) => {
    const name = attribute(tag, 'name');
    return name === undefined ? [] : [[name, attribute(tag, 'value') ?? ''] as const];
  });
  return { action, fields: Object.fromEntries(fields) };
}

/** A person's browser at the provider: it keeps the provider's cookies, follows the provider's own redirects and sends nothing anywhere else. No error quotes an address or a page. */
export function keycloakBrowser(issuer: string, send: typeof fetch = fetch) {
  const provider = new URL(issuer).origin;
  const jar = new Map<string, string>();

  /** Gives the page the provider answers with, or the address it sends the browser away to. */
  async function visit(address: string, form?: Readonly<Record<string, string>>): Promise<{ readonly page: string; readonly at: string } | { readonly away: string }> {
    let next = address;
    let body = form;
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      if (new URL(next).origin !== provider) {
        if (hop === 0) throw new Error('the address is not one of this provider');
        return { away: next };
      }
      const answer = await send(next, {
        redirect: 'manual',
        signal: AbortSignal.timeout(DEADLINE_MS),
        headers: { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') },
        ...(body === undefined ? {} : { method: 'POST', body: new URLSearchParams(body) }),
      });
      body = undefined;
      for (const line of answer.headers.getSetCookie()) {
        const [pair = ''] = line.split(';', 1);
        const at = pair.indexOf('=');
        jar.set(pair.slice(0, at), pair.slice(at + 1));
      }
      const location = answer.headers.get('location');
      if (location === null) {
        const page = await answer.text();
        expect(answer.status, 'a page of the provider').toBe(200);
        return { page, at: next };
      }
      await answer.body?.cancel();
      next = new URL(location, next).href;
    }
    throw new Error('the provider redirected too often');
  }

  return {
    /** What the browser gets at this address: sent straight back, or asked for a name and password. */
    async open(authorizationUrl: string): Promise<{ readonly away: string } | { readonly asksForPassword: boolean }> {
      const answer = await visit(authorizationUrl);
      return 'away' in answer ? answer : { asksForPassword: 'password' in formOf(answer.page).fields };
    },
    /** Signs the person in at the provider and gives the address it sends the browser back to. */
    async signIn(authorizationUrl: string, { username, password }: KeycloakUser): Promise<string> {
      const asked = await visit(authorizationUrl);
      if ('away' in asked) return asked.away;
      const { action, fields } = formOf(asked.page);
      const answer = await visit(new URL(action, asked.at).href, { ...fields, username, password });
      if ('page' in answer) throw new Error(`the provider did not send ${username} back`);
      return answer.away;
    },
    /** Opens the provider's end-session address, confirms there if asked, and gives where the browser is sent. */
    async signOut(endSessionUrl: string): Promise<string> {
      const asked = await visit(endSessionUrl);
      if ('away' in asked) return asked.away;
      const { action, fields } = formOf(asked.page);
      const answer = await visit(new URL(action, asked.at).href, fields);
      if ('page' in answer) throw new Error('the provider did not send the browser on after sign-out');
      return answer.away;
    },
  };
}
