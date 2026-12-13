import { parseArgs } from 'node:util';
import { startTestIdp, type TestIdp, type TestIdpOptions } from './provider.js';

const DEV_PORT = 9400;
/** The usual ports of the application's API and web server. */
const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://localhost:8080', 'http://127.0.0.1:8080'];

function originOf(address: string): string {
  const url = URL.parse(address);
  const web = url !== null && (url.protocol === 'http:' || url.protocol === 'https:');
  if (!web || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error('--public-url takes the http or https address of the application, with no path, query or user');
  }
  return url.origin;
}

export function devOptions(argv: readonly string[]): TestIdpOptions {
  const { values } = parseArgs({ args: [...argv], options: { port: { type: 'string' }, 'public-url': { type: 'string', multiple: true } } });
  const port = values.port === undefined ? DEV_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port takes a port number');
  const origins = values['public-url']?.map(originOf) ?? DEV_ORIGINS;
  return {
    port,
    redirectUris: origins.map((origin) => `${origin}/v1/auth/oidc/callback`),
    postLogoutRedirectUris: origins.flatMap((origin) => [`${origin}/`, `${origin}/signin`]),
  };
}

export async function runDevIdp(argv: readonly string[], out: (text: string) => void): Promise<TestIdp> {
  const options = devOptions(argv);
  const idp = await startTestIdp(options);
  const list = (items: readonly string[]): string => items.join('\n                 ');
  out(
    `${[
      'Test identity provider, for development only. Everything below is synthetic.',
      `  issuer         ${idp.issuer}`,
      `  client ID      ${idp.clientId}`,
      `  client secret  ${idp.clientSecret}`,
      `  redirect URIs  ${list(options.redirectUris)}`,
      `  after sign-out ${list(options.postLogoutRedirectUris ?? [])}`,
      `  people         ${list(idp.users.map((user) => `${user.name} (${user.groups.join(', ') || 'no group'})`))}`,
      'Stop it with Ctrl-C.',
    ].join('\n')}\n`,
  );
  return idp;
}
