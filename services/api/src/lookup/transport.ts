import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest, Agent } from 'node:https';
import { isIP } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { LookupDispatchState } from '@neburyx/contracts';
import { checkLookupResult, lookupResultSchema, type LookupProvider, type LookupRequest, type LookupResult } from '@neburyx-kit/contracts';
import { AppError } from '../errors.js';
import { canonicalJson } from '../gate/cursor/binding.js';
import { addressClass, usableAddresses } from './address.js';
import type { LookupDestinationConfig } from './registry.js';
import type { LookupRunning } from './running.js';

/** The reasons a lookup is `unavailable`, each a stable code: never the destination's own text, a value or an error message of the network library. */
const UNAVAILABLE = ['credential-missing', 'address-refused', 'resolve-failed', 'connect-failed', 'timeout', 'too-large', 'not-json', 'invalid-answer', 'bad-status', 'destination-unavailable'] as const;
type UnavailableCode = (typeof UNAVAILABLE)[number];

/** A cancel rejects the promise; it is never an answer, and so is never reported as not found. */
export class LookupCancelled extends Error {
  constructor() {
    super('the lookup was cancelled');
    this.name = 'LookupCancelled';
  }
}

/** What `beforeDispatch` rejected with, told apart from a failure of the request. */
class Refused extends Error {
  constructor(readonly refusal: unknown) {
    super('the request may not be sent');
  }
}

class Unavailable extends Error {
  constructor(readonly code: UnavailableCode) {
    super(code);
  }
}

/** What a test may inject. The product passes none of it: the system resolver, the process environment and the system's trusted certificates are used. */
export interface TransportDeps {
  readonly resolve?: (host: string) => Promise<readonly string[]>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => Date;
  /** Certificates a test stand-in is trusted by; the product trusts the system's. */
  readonly ca?: string | Buffer;
  /** A test may allow an address the transport always refuses (a stand-in on the loopback address); nothing else can. */
  readonly permitAddress?: (address: string) => boolean;
}

interface TransportCall {
  readonly destination: LookupDestinationConfig;
  /** The approved parameters; their canonical bytes are the whole request body. */
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly signal: AbortSignal;
  /** Filled as the request goes: the bytes read from the destination so far, decoded, so a cut-short read still says how much was read, and whether the request had been fully written to it. */
  readonly read?: { bytes: number; dispatched: LookupDispatchState };
  /** Asked once the verified connection is up, as the last thing before the request is written to it: a rejection sends nothing and is what `send` rejects with. */
  readonly beforeDispatch?: () => Promise<void>;
}

const USER_AGENT = 'neburyx-lookup';
const JSON_TYPE = /^application\/(?:[\w.+-]+\+)?json\s*(?:;.*)?$/i;

const defaultResolve = async (host: string): Promise<readonly string[]> => (await dnsLookup(host, { all: true, verbatim: true })).map((entry) => entry.address);

const hostOf = (url: URL): string => (url.hostname.startsWith('[') && url.hostname.endsWith(']') ? url.hostname.slice(1, -1) : url.hostname);

type Decoder = ReturnType<typeof createGunzip>;
function decoderFor(encoding: string | undefined): Decoder | null | undefined {
  const name = (encoding ?? 'identity').trim().toLowerCase();
  if (name === 'identity' || name === '') return null;
  if (name === 'gzip' || name === 'x-gzip') return createGunzip();
  if (name === 'deflate') return createInflate();
  if (name === 'br') return createBrotliDecompress();
  return undefined;
}

interface Answer {
  readonly statusCode: number;
  readonly contentType: string | undefined;
  readonly body: Buffer;
}

function exchange(call: TransportCall, deps: TransportDeps, address: string, url: URL, literal: boolean, body: string, headers: Record<string, string>, signal: AbortSignal): Promise<Answer> {
  const { destination } = call;
  return new Promise<Answer>((resolve, reject) => {
    const agent = new Agent({ keepAlive: false });
    const request = httpsRequest(
      {
        method: 'POST',
        host: address,
        port: url.port === '' ? 443 : Number(url.port),
        path: url.pathname,
        headers: { ...headers, 'Content-Length': String(Buffer.byteLength(body, 'utf8')) },
        agent,
        rejectUnauthorized: true,
        // the name is the SNI and the name the certificate is checked against; an IP literal has neither, so the certificate is checked against the IP
        ...(literal ? {} : { servername: hostOf(url) }),
        ...(deps.ca === undefined ? {} : { ca: deps.ca }),
        signal,
      },
      (response) => {
        const decoder = decoderFor(response.headers['content-encoding']);
        if (decoder === undefined) {
          response.destroy();
          reject(new Unavailable('invalid-answer'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        const take = (chunk: Buffer): void => {
          size += chunk.length;
          if (call.read !== undefined) call.read.bytes = size;
          if (size > destination.maxResultBytes) {
            response.destroy();
            decoder?.destroy();
            request.destroy();
            reject(new Unavailable('too-large'));
            return;
          }
          chunks.push(chunk);
        };
        const finish = (): void => resolve({ statusCode: response.statusCode ?? 0, contentType: response.headers['content-type'], body: Buffer.concat(chunks) });
        if (decoder === null) {
          response.on('data', take);
          response.on('end', finish);
        } else {
          // the cap counts decoded bytes, so a small compressed answer cannot grow past it
          response.pipe(decoder);
          decoder.on('data', take);
          decoder.on('end', finish);
          decoder.on('error', () => reject(new Unavailable('invalid-answer')));
        }
        response.on('error', (error) => reject(error));
      },
    );
    // the connection failed or closed: nothing can be written to it from then on
    let gone = false;
    request.on('error', (error) => {
      gone = true;
      reject(error);
    });
    // the request is written only once the verified connection is up and the look before the dispatch has passed, so that none of the connection's setup lies between that look and the payload
    const write = (): void => {
      // the look may have outlasted the request's time, the person's patience or the connection
      if (signal.aborted || gone) return;
      // `unknown` from here (the request is written to the connection at once, but nothing confirms it), `yes` once the write is flushed; before this nothing could have left
      if (call.read !== undefined && call.read.dispatched === 'no') call.read.dispatched = 'unknown';
      // marking it may have ended the request
      if (!signal.aborted) request.end(body, 'utf8');
    };
    request.on('socket', (socket) =>
      void socket.once('secureConnect', () => {
        void Promise.resolve(call.beforeDispatch?.()).then(write, (error: unknown) => {
          reject(new Refused(error));
          request.destroy();
        });
      }),
    );
    request.on('finish', () => {
      if (call.read !== undefined) call.read.dispatched = 'yes';
    });
    request.on('close', () => {
      gone = true;
      agent.destroy();
    });
  });
}

function answerOf(destination: LookupDestinationConfig, answer: Answer, now: Date): LookupResult {
  if (answer.statusCode < 200 || answer.statusCode > 299) throw new Unavailable('bad-status');
  if (answer.contentType === undefined || !JSON_TYPE.test(answer.contentType)) throw new Unavailable('not-json');
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body.toString('utf8'));
  } catch {
    throw new Unavailable('not-json');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Unavailable('invalid-answer');
  const record = parsed as Record<string, unknown>;
  if (record['status'] === 'unavailable') throw new Unavailable('destination-unavailable');
  // the host decides where an item comes from and when it was retrieved; whatever the destination put in `origin` or `provenance` is dropped
  const candidate = record['status'] === 'found' && Array.isArray(record['items'])
    ? { status: 'found', items: record['items'].map((item: unknown) => ({ origin: 'external', provenance: { provider: destination.id, retrievedAt: now.toISOString() }, data: typeof item === 'object' && item !== null ? (item as Record<string, unknown>)['data'] : undefined })) }
    : record;
  const result = lookupResultSchema.safeParse(candidate);
  if (!result.success || checkLookupResult(result.data).length > 0) throw new Unavailable('invalid-answer');
  return result.data;
}

export interface LookupTransport {
  /** Sends one approved request and answers what came back as a `LookupResult`; a cancel rejects with `LookupCancelled`. */
  send(call: TransportCall): Promise<LookupResult>;
}

export function createLookupTransport(deps: TransportDeps = {}): LookupTransport {
  const resolveHost = deps.resolve ?? defaultResolve;
  const env = deps.env ?? process.env;
  const now = deps.now ?? (() => new Date());

  async function run(call: TransportCall, signal: AbortSignal): Promise<LookupResult> {
    const { destination } = call;
    // the credential is read now, and a request is never sent without the one the destination names
    let credential: string | undefined;
    if (destination.credentialEnv !== undefined) {
      credential = env[destination.credentialEnv];
      if (credential === undefined || credential === '') throw new Unavailable('credential-missing');
    }
    const url = new URL(destination.url);
    const host = hostOf(url);
    const literal = isIP(host) !== 0;
    let addresses: readonly string[];
    if (literal) {
      addresses = [host];
    } else {
      try {
        addresses = await resolveHost(host);
      } catch {
        throw new Unavailable('resolve-failed');
      }
      if (addresses.length === 0) throw new Unavailable('resolve-failed');
      if (signal.aborted) throw signal.reason;
    }
    const permitted = deps.permitAddress !== undefined && addresses.every(deps.permitAddress);
    // an IP literal is allowed with the destination's flag and a private address only, checked again here
    const usable = permitted ? addresses : literal ? (destination.allowPrivateAddress && addressClass(host) === 'private' ? addresses : undefined) : usableAddresses(addresses, destination.allowPrivateAddress);
    const [address] = usable ?? [];
    if (address === undefined) throw new Unavailable('address-refused');
    const body = canonicalJson(call.parameters);
    const headers: Record<string, string> = { 'Content-Type': 'application/json', 'Accept-Encoding': 'identity', Host: url.host, 'User-Agent': USER_AGENT, Connection: 'close' };
    if (credential !== undefined) headers['Authorization'] = `Bearer ${credential}`;
    const answer = await exchange(call, deps, address, url, literal, body, headers, signal);
    return answerOf(destination, answer, now());
  }

  return {
    async send(given) {
      // the transport always tracks the dispatch, for the caller's record or for its own answer
      const call: TransportCall & { readonly read: { bytes: number; dispatched: LookupDispatchState } } = { ...given, read: given.read ?? { bytes: 0, dispatched: 'no' } };
      if (call.signal.aborted) throw new LookupCancelled();
      const limit = new AbortController();
      const timer = setTimeout(() => limit.abort(new Unavailable('timeout')), call.destination.timeoutMs);
      const cancelled = (): void => limit.abort(new LookupCancelled());
      call.signal.addEventListener('abort', cancelled, { once: true });
      const stopped = new Promise<never>((_resolve, reject) => limit.signal.addEventListener('abort', () => reject(limit.signal.reason), { once: true }));
      // the loser of the race would otherwise be an unhandled rejection; the winner's error is handled by the catch below
      stopped.catch(() => undefined);
      try {
        const running = run(call, limit.signal);
        running.catch(() => undefined);
        return await Promise.race([running, stopped]);
      } catch (error) {
        // whichever ended the request first is what it was: a cancel by the person, the destination's own timeout, or a refusal
        if (call.signal.aborted) throw new LookupCancelled();
        if (error instanceof Refused) throw error.refusal;
        // a wait that ran out is a timeout only for a request that had left; before that the destination was never reached
        if (limit.signal.aborted) return { status: 'unavailable', code: call.read.dispatched === 'no' ? 'connect-failed' : 'timeout' };
        if (error instanceof Unavailable) return { status: 'unavailable', code: error.code };
        return { status: 'unavailable', code: 'connect-failed' };
      } finally {
        clearTimeout(timer);
        call.signal.removeEventListener('abort', cancelled);
      }
    },
  };
}

/**
 * The part A port for one destination and one person. It only ever gets a request the host already approved: its approval, kind and subject are not sent, only the parameters.
 * A second request of the person while one runs is refused (`lookup-running`); the limit is per process and protects the destination from a double click.
 */
export function createLookupProvider(destination: LookupDestinationConfig, userId: string, deps: { readonly transport: LookupTransport; readonly running: LookupRunning; readonly read?: { bytes: number; dispatched: LookupDispatchState }; readonly beforeDispatch?: () => Promise<void> }): LookupProvider {
  return {
    async lookup(request: LookupRequest, signal: AbortSignal): Promise<LookupResult> {
      const end = deps.running.begin(userId);
      if (end === undefined) throw new AppError('CONFLICT', { reason: 'lookup-running' });
      try {
        return await deps.transport.send({ destination, parameters: request.parameters, signal, ...(deps.read === undefined ? {} : { read: deps.read }), ...(deps.beforeDispatch === undefined ? {} : { beforeDispatch: deps.beforeDispatch }) });
      } finally {
        end();
      }
    },
  };
}
