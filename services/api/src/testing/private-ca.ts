import { execFileSync } from 'node:child_process';
import { request } from 'node:https';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface PrivateCa {
  /** The file that holds the authority's certificate: what `NODE_EXTRA_CA_CERTS` names. */
  readonly authorityFile: string;
  readonly authority: string;
  /** What a server presents: its certificate, then nothing more, as an operator's server holds it. */
  readonly server: { readonly chain: string; readonly key: string };
  remove(): void;
}

const AUTHORITY_CONFIG = `[req]
distinguished_name = dn
x509_extensions = ca
prompt = no
[dn]
CN = Synthetic private authority
[ca]
basicConstraints = critical, CA:TRUE
keyUsage = critical, keyCertSign, cRLSign
subjectKeyIdentifier = hash
`;

const SERVER_EXTENSIONS = `basicConstraints = CA:FALSE
keyUsage = critical, digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:localhost, IP:127.0.0.1, IP:::1
`;

const OPENSSL_MS = 30_000;

/** A `fetch` for the browser of a test, that trusts the authority given and no other it is not otherwise told of: its own agent, so the trust of the process is not touched. Redirects are never followed. */
export function fetchTrusting(authority: string): typeof fetch {
  return async (input, init) => {
    const address = new URL(input instanceof Request ? input.url : String(input));
    const headers = new Headers(init?.headers);
    const body = init?.body === undefined || init.body === null ? undefined : String(init.body);
    if (body !== undefined && !headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded');
    return new Promise<Response>((resolve, reject) => {
      const sent = request(address, { method: init?.method ?? 'GET', agent: false, ca: authority, headers: Object.fromEntries(headers), ...(init?.signal === undefined || init.signal === null ? {} : { signal: init.signal }) }, (answer) => {
        const chunks: Buffer[] = [];
        answer.on('data', (chunk: Buffer) => chunks.push(chunk));
        answer.once('error', reject);
        answer.once('end', () => {
          const received = new Headers();
          for (const [name, value] of Object.entries(answer.headers)) for (const one of [value].flat()) if (one !== undefined) received.append(name, one);
          const status = answer.statusCode ?? 0;
          resolve(new Response([204, 205, 304].includes(status) ? null : Buffer.concat(chunks), { status, headers: received }));
        });
      });
      sent.once('error', reject);
      sent.end(body);
    });
  };
}

/** A certificate authority of its own for one run, and a certificate it signed for this machine; nothing outside the folder it makes is touched, and `remove` deletes the folder. */
export function makePrivateCa(): PrivateCa {
  const folder = mkdtempSync(join(tmpdir(), 'private-ca-'));
  const at = (name: string): string => join(folder, name);
  const openssl = (...args: readonly string[]): void => void execFileSync('openssl', [...args], { cwd: folder, stdio: 'pipe', timeout: OPENSSL_MS });
  try {
    writeFileSync(at('ca.cnf'), AUTHORITY_CONFIG);
    writeFileSync(at('server.ext'), SERVER_EXTENSIONS);
    openssl('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '2', '-config', 'ca.cnf');
    openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=localhost');
    openssl('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.pem', '-days', '2', '-extfile', 'server.ext');
    return { authorityFile: at('ca.pem'), authority: readFileSync(at('ca.pem'), 'utf8'), server: { chain: readFileSync(at('server.pem'), 'utf8'), key: readFileSync(at('server.key'), 'utf8') }, remove: () => rmSync(folder, { recursive: true, force: true }) };
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw new Error('the certificates of the test could not be made: `openssl` must be on the path', { cause: error });
  }
}
