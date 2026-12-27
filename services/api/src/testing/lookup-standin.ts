import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LOOKUP_HOST } from './lookup.js';

/** One request as the stand-in received it. */
interface Recorded {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingHttpHeaders;
  readonly rawHeaders: readonly string[];
  readonly body: string;
}

export type Handler = (request: IncomingMessage, response: ServerResponse, recorded: Recorded) => void;

export interface Standin {
  readonly port: number;
  readonly ca: string;
  readonly requests: Recorded[];
  /** Replaces what the stand-in does with a request; the default answers a plain `not-found`. */
  handle(handler: Handler): void;
  /** Connections whose TLS handshake the stand-in has completed. */
  readonly secured: { count: number };
  /** Requests whose first bytes the stand-in has read, whole or not. */
  readonly started: { count: number };
  /** Closes every open connection. */
  drop(): void;
  /** Connections that were closed before the stand-in answered. */
  readonly aborted: { count: number };
  close(): Promise<void>;
}

/** A self-signed certificate for the reserved test name and the loopback address, made with the system's openssl in a folder that is removed with the stand-in. */
function certificate(folder: string): { readonly key: string; readonly cert: string } {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(folder, 'key.pem'), '-out', join(folder, 'cert.pem'), '-days', '2', '-subj', `/CN=${LOOKUP_HOST}`, '-addext', `subjectAltName=DNS:${LOOKUP_HOST},IP:127.0.0.1`], { stdio: 'ignore' });
  return { key: readFileSync(join(folder, 'key.pem'), 'utf8'), cert: readFileSync(join(folder, 'cert.pem'), 'utf8') };
}

export async function startStandin(): Promise<Standin> {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-standin-'));
  const { key, cert } = certificate(folder);
  const requests: Recorded[] = [];
  const aborted = { count: 0 };
  const secured = { count: 0 };
  const started = { count: 0 };
  let handler: Handler = (_request, response) => {
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'not-found' }));
  };
  const server: Server = createServer({ key, cert }, (request, response) => {
    started.count += 1;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const recorded: Recorded = { method: request.method, url: request.url, headers: request.headers, rawHeaders: request.rawHeaders, body: Buffer.concat(chunks).toString('utf8') };
      requests.push(recorded);
      response.on('close', () => {
        if (!response.writableFinished) aborted.count += 1;
      });
      handler(request, response, recorded);
    });
  });
  server.on('secureConnection', () => void (secured.count += 1));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    ca: cert,
    requests,
    aborted,
    secured,
    started,
    drop: () => server.closeAllConnections(),
    handle: (next) => {
      handler = next;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
