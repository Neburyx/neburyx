import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOOKUP_HOST, destinationOf, lookupFileText, lookupMapping, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { startStandin, type Handler, type Standin } from '../testing/lookup-standin.js';
import { loadLookupConfig } from './load.js';
import { createLookupRunning } from './running.js';
import type { LookupDispatchState } from '@neburyx/contracts';
import { createLookupProvider, createLookupTransport, LookupCancelled, type TransportDeps } from './transport.js';

let standin: Standin;
beforeAll(async () => {
  standin = await startStandin();
});
afterAll(async () => {
  await standin.close();
  removeLookupFolders();
});

const LOOPBACK = '127.0.0.1';
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Handler => (_request, response) => {
  response.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(typeof body === 'string' ? body : JSON.stringify(body));
};

const destination = (over: Record<string, unknown> = {}, url = `https://${LOOKUP_HOST}:${standin.port}/v1/check`) => {
  const registry = loadLookupConfig(makeLookupFile(lookupFileText(destinationOf({ url, ...over }))), lookupMapping());
  const [found] = registry.destinations();
  if (found === undefined) throw new Error('the fixture has a destination');
  return found;
};
const standinDeps = (over: TransportDeps = {}): TransportDeps => ({ resolve: () => Promise.resolve([LOOPBACK]), ca: standin.ca, permitAddress: (address) => address === LOOPBACK, ...over });
const PARAMETERS = { subject_name: 'Ana Distinct', subject_code: 'CODE-91357' };
const send = (over: { destination?: ReturnType<typeof destination>; deps?: TransportDeps; signal?: AbortSignal; parameters?: Record<string, unknown> } = {}) =>
  createLookupTransport(standinDeps(over.deps)).send({ destination: over.destination ?? destination(), parameters: over.parameters ?? PARAMETERS, signal: over.signal ?? new AbortController().signal });
const reset = (): void => {
  standin.requests.length = 0;
  standin.aborted.count = 0;
  standin.handle(json(200, { status: 'not-found' }));
};

describe('the request that leaves', () => {
  it('is one HTTPS POST of the approved parameters, with no query, no redirect followed, no retry and no environment proxy', async () => {
    reset();
    process.env['HTTPS_PROXY'] = 'http://127.0.0.1:9';
    process.env['NODE_USE_ENV_PROXY'] = '1';
    try {
      expect(await send()).toEqual({ status: 'not-found' });
    } finally {
      delete process.env['HTTPS_PROXY'];
      delete process.env['NODE_USE_ENV_PROXY'];
    }
    expect(standin.requests).toHaveLength(1);
    expect(standin.requests[0]).toMatchObject({ method: 'POST', url: '/v1/check', body: '{"subject_code":"CODE-91357","subject_name":"Ana Distinct"}' });
    expect(standin.requests[0]?.url).not.toContain('?');
    expect(standin.requests[0]?.url).not.toContain('Ana');
    standin.handle((_request, response) => void response.writeHead(302, { Location: `https://${LOOKUP_HOST}:${standin.port}/elsewhere` }).end());
    expect(await send()).toEqual({ status: 'unavailable', code: 'bad-status' });
    standin.handle(json(500, 'SECRET-ERROR-TEXT'));
    const failed = await send();
    expect(failed).toEqual({ status: 'unavailable', code: 'bad-status' });
    expect(JSON.stringify(failed)).not.toContain('SECRET');
    // one request for each send: the redirect target was never asked for and nothing was retried
    expect(standin.requests.map((request) => request.url)).toEqual(['/v1/check', '/v1/check', '/v1/check']);
  });

  it('has only the fixed headers and a body of the parameters alone', async () => {
    reset();
    await send({ destination: destination({ credentialEnv: 'LOOKUP_TEST_KEY' }), deps: { env: { LOOKUP_TEST_KEY: 'a-secret-credential' } } });
    const [seen] = standin.requests;
    const names = Object.keys(seen?.headers ?? {}).sort();
    expect(names).toEqual(['accept-encoding', 'authorization', 'connection', 'content-length', 'content-type', 'host', 'user-agent']);
    expect(seen?.headers['accept-encoding']).toBe('identity');
    expect(seen?.headers['content-type']).toBe('application/json');
    expect(seen?.headers['host']).toBe(`${LOOKUP_HOST}:${standin.port}`);
    expect(seen?.headers['user-agent']).toBe('neburyx-lookup');
    expect(seen?.headers['authorization']).toBe('Bearer a-secret-credential');
    for (const word of ['approval', 'subject', 'node_a', 'kind', 'check"']) expect(seen?.body).not.toContain(word === 'subject' ? 'subject":' : word);
    reset();
    await send();
    expect(Object.keys(standin.requests[0]?.headers ?? {})).not.toContain('authorization');
    expect(Object.keys(standin.requests[0]?.headers ?? {})).not.toContain('cookie');
    expect(Object.keys(standin.requests[0]?.headers ?? {})).not.toContain('referer');
  });
});

describe('the address policy at send', () => {
  const refusedAddresses = ['127.0.0.1', '::1', '169.254.169.254', '169.254.1.1', 'fd00:ec2::254', '100.100.100.200', '100.64.0.1', '198.18.0.1', '192.0.0.8', '240.0.0.1', '255.255.255.255', '0.0.0.0', '224.0.0.1', 'ff02::1', 'fe80::1', '64:ff9b::a9fe:a9fe', '2002:a9fe:a9fe::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '::ffff:169.254.169.254', '::a9fe:a9fe'];
  it.each(refusedAddresses.flatMap((address) => [false, true].map((flag) => [address, flag] as const)))('refuses %s before any connection, with the private flag %s', async (address, flag) => {
    reset();
    const result = await createLookupTransport({ resolve: () => Promise.resolve([address]), ca: standin.ca }).send({ destination: destination({ allowPrivateAddress: flag }), parameters: PARAMETERS, signal: new AbortController().signal });
    expect(result).toEqual({ status: 'unavailable', code: 'address-refused' });
    expect(standin.requests).toHaveLength(0);
  });

  it.each([[false], [true]])('refuses an answer that mixes a private and a refused address, with the flag %s, and a private address without the flag', async (flag) => {
    reset();
    const transport = createLookupTransport({ resolve: () => Promise.resolve(['10.1.2.3', '169.254.169.254']), ca: standin.ca });
    expect(await transport.send({ destination: destination({ allowPrivateAddress: flag }), parameters: PARAMETERS, signal: new AbortController().signal })).toEqual({ status: 'unavailable', code: 'address-refused' });
    const privateOnly = createLookupTransport({ resolve: () => Promise.resolve(['10.1.2.3']), ca: standin.ca });
    expect(await privateOnly.send({ destination: destination(), parameters: PARAMETERS, signal: new AbortController().signal })).toEqual({ status: 'unavailable', code: 'address-refused' });
    expect(standin.requests).toHaveLength(0);
  });

  it('resolves once and connects to the checked address, so a resolver that answers differently the second time changes nothing', async () => {
    reset();
    let calls = 0;
    const result = await send({ deps: { resolve: () => Promise.resolve(++calls === 1 ? [LOOPBACK] : ['169.254.169.254']) } });
    expect(result).toEqual({ status: 'not-found' });
    expect(calls).toBe(1);
    expect(standin.requests).toHaveLength(1);
  });

  it('sets the Host and the name the certificate is checked against to the configured name, and refuses a certificate for another name', async () => {
    reset();
    expect(await send({ destination: destination({}, `https://other.example.test:${standin.port}/v1/check`) })).toEqual({ status: 'unavailable', code: 'connect-failed' });
    expect(standin.requests).toHaveLength(0);
  });

  it('checks an IP literal host again at send: refused without the flag and for an address that is never allowed, and its certificate is checked against the IP', async () => {
    reset();
    const literal = (over: Record<string, unknown>) => ({ ...destination(), url: `https://${LOOPBACK}:${standin.port}/v1/check`, host: LOOPBACK, ...over }) as ReturnType<typeof destination>;
    expect(await send({ destination: literal({}), deps: { permitAddress: () => false } })).toEqual({ status: 'unavailable', code: 'address-refused' });
    expect(await send({ destination: literal({ allowPrivateAddress: true }), deps: { permitAddress: () => false } })).toEqual({ status: 'unavailable', code: 'address-refused' });
    expect(standin.requests).toHaveLength(0);
    // only a test injection allows the loopback address; the connection then carries no name, and the certificate holds the IP
    expect(await send({ destination: literal({}) })).toEqual({ status: 'not-found' });
    expect(standin.requests).toHaveLength(1);
    expect(standin.requests[0]?.headers['host']).toBe(`${LOOPBACK}:${standin.port}`);
  });

  it('refuses a name that resolves to nothing, or fails to resolve, as resolve-failed', async () => {
    expect(await send({ deps: { resolve: () => Promise.resolve([]) } })).toEqual({ status: 'unavailable', code: 'resolve-failed' });
    expect(await send({ deps: { resolve: () => Promise.reject(new Error('SECRET-DNS-TEXT')) } })).toEqual({ status: 'unavailable', code: 'resolve-failed' });
  });
});

describe('the limits and the answer', () => {
  it('asks for an identity encoding, stops at the destination timeout, and refuses an answer over the cap however it is compressed', async () => {
    reset();
    standin.handle(() => undefined);
    expect(await send({ destination: destination({ timeoutMs: 1000 }) })).toEqual({ status: 'unavailable', code: 'timeout' });
    reset();
    standin.handle(json(200, JSON.stringify({ status: 'found', items: [{ data: { text: 'x'.repeat(2000) } }] })));
    expect(await send({ destination: destination({ maxResultBytes: 256 }) })).toEqual({ status: 'unavailable', code: 'too-large' });
    const bomb = gzipSync(JSON.stringify({ status: 'found', items: [{ data: { text: 'x'.repeat(100_000) } }] }));
    expect(bomb.length).toBeLessThan(256);
    standin.handle((_request, response) => void response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }).end(bomb));
    expect(await send({ destination: destination({ maxResultBytes: 256 }) })).toEqual({ status: 'unavailable', code: 'too-large' });
    const small = gzipSync(JSON.stringify({ status: 'not-found' }));
    standin.handle((_request, response) => void response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' }).end(small));
    expect(await send()).toEqual({ status: 'not-found' });
    standin.handle((_request, response) => void response.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'compress' }).end('x'));
    expect(await send()).toEqual({ status: 'unavailable', code: 'invalid-answer' });
  });

  it('refuses an answer that is not JSON, or does not fit the lookup result, with a stable code and none of its text', async () => {
    reset();
    standin.handle((_request, response) => void response.writeHead(200, { 'Content-Type': 'text/plain' }).end('{"status":"not-found"}'));
    expect(await send()).toEqual({ status: 'unavailable', code: 'not-json' });
    standin.handle(json(200, 'not json at all SECRET-TEXT'));
    expect(await send()).toEqual({ status: 'unavailable', code: 'not-json' });
    for (const body of [[], { status: 'maybe' }, { status: 'found' }, { status: 'found', items: [{ data: 'text' }] }, { status: 'found', items: [{}] }, { status: 'not-found', extra: 1 }]) {
      standin.handle(json(200, body));
      expect(await send()).toEqual({ status: 'unavailable', code: 'invalid-answer' });
    }
    standin.handle(json(200, { status: 'unavailable', code: 'SECRET-PROVIDER-CODE', message: 'SECRET-PROVIDER-MESSAGE' }));
    const forwarded = await send();
    expect(forwarded).toEqual({ status: 'unavailable', code: 'destination-unavailable' });
  });

  it('takes a found answer with items, and sets the provider and the time itself whatever the destination sent', async () => {
    reset();
    standin.handle(json(200, { status: 'found', items: [{ origin: 'graph', provenance: { provider: 'someone-else', retrievedAt: '1999-01-01T00:00:00.000Z' }, data: { rating: 'low' } }] }));
    const fixed = new Date('2026-12-04T10:00:00.000Z');
    const result = await send({ deps: { now: () => fixed } });
    expect(result).toEqual({ status: 'found', items: [{ origin: 'external', provenance: { provider: 'outside-one', retrievedAt: fixed.toISOString() }, data: { rating: 'low' } }] });
  });
});

describe('the credential', () => {
  it('is read at the moment of the send, never sent without when the destination names one, and never in the result', async () => {
    reset();
    const env: Record<string, string | undefined> = {};
    const named = destination({ credentialEnv: 'LOOKUP_TEST_KEY' });
    expect(await send({ destination: named, deps: { env } })).toEqual({ status: 'unavailable', code: 'credential-missing' });
    env['LOOKUP_TEST_KEY'] = '';
    expect(await send({ destination: named, deps: { env } })).toEqual({ status: 'unavailable', code: 'credential-missing' });
    expect(standin.requests).toHaveLength(0);
    env['LOOKUP_TEST_KEY'] = 'first-value';
    await send({ destination: named, deps: { env } });
    env['LOOKUP_TEST_KEY'] = 'second-value';
    const result = await send({ destination: named, deps: { env } });
    expect(standin.requests.map((request) => request.headers['authorization'])).toEqual(['Bearer first-value', 'Bearer second-value']);
    expect(JSON.stringify(result)).not.toContain('value');
  });
});

describe('the provider of one person', () => {
  const request = { approvalId: 'a-1', kind: 'check', subject: { sourceId: 'demo', entityType: 'node_a', stableId: 'A-1' }, parameters: PARAMETERS };

  it('refuses a second request of the same person while the first runs, and allows the next one when it ends', async () => {
    reset();
    let release: (() => void) | undefined;
    standin.handle((_request, response) => {
      release = () => void response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"status":"not-found"}');
    });
    const running = createLookupRunning();
    const provider = createLookupProvider(destination(), 'user-1', { transport: createLookupTransport(standinDeps()), running });
    const first = provider.lookup(request, new AbortController().signal);
    await expect.poll(() => standin.requests.length).toBe(1);
    await expect(provider.lookup(request, new AbortController().signal)).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'lookup-running' } });
    // another person is not held up by it
    expect(running.begin('user-2')).toBeDefined();
    release?.();
    expect(await first).toEqual({ status: 'not-found' });
    reset();
    expect(await provider.lookup(request, new AbortController().signal)).toEqual({ status: 'not-found' });
  });

  it('is cancelled by the abort, which reaches the stand-in, and a cancel is a rejection and never a not-found', async () => {
    reset();
    standin.handle(() => undefined);
    const provider = createLookupProvider(destination(), 'user-1', { transport: createLookupTransport(standinDeps()), running: createLookupRunning() });
    const controller = new AbortController();
    const pending = provider.lookup(request, controller.signal);
    await expect.poll(() => standin.requests.length).toBe(1);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(LookupCancelled);
    await expect.poll(() => standin.aborted.count).toBe(1);
    const early = new AbortController();
    early.abort();
    await expect(provider.lookup(request, early.signal)).rejects.toBeInstanceOf(LookupCancelled);
    expect(standin.requests).toHaveLength(1);
  });

  it('ends at the destination timeout and at a cancel while the name is still being resolved', async () => {
    reset();
    const never = standinDeps({ resolve: () => new Promise<readonly string[]>(() => undefined) });
    expect(await send({ destination: destination({ timeoutMs: 1000 }), deps: never })).toEqual({ status: 'unavailable', code: 'connect-failed' });
    const controller = new AbortController();
    const pending = send({ signal: controller.signal, deps: never });
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(LookupCancelled);
    expect(standin.requests).toHaveLength(0);
  });

  it('says what it knows of the dispatch: no before the connection, unknown once it is up and before the flush, yes after it', async () => {
    reset();
    standin.handle(() => undefined);
    const wait = { bytes: 0, dispatched: 'no' as LookupDispatchState };
    expect(await createLookupTransport(standinDeps()).send({ destination: destination({ timeoutMs: 1000 }), parameters: request.parameters, signal: new AbortController().signal, read: wait })).toEqual({ status: 'unavailable', code: 'timeout' });
    expect(wait.dispatched).toBe('yes');
    const never = { bytes: 0, dispatched: 'no' as LookupDispatchState };
    expect(await createLookupTransport(standinDeps({ resolve: () => new Promise<readonly string[]>(() => undefined) })).send({ destination: destination({ timeoutMs: 1000 }), parameters: request.parameters, signal: new AbortController().signal, read: never })).toEqual({ status: 'unavailable', code: 'connect-failed' });
    expect(never.dispatched).toBe('no');
    const before = { bytes: 0, dispatched: 'no' as LookupDispatchState };
    const early = new AbortController();
    const cancelledEarly = createLookupTransport(standinDeps({ resolve: () => new Promise<readonly string[]>(() => undefined) })).send({ destination: destination(), parameters: request.parameters, signal: early.signal, read: before });
    early.abort();
    await expect(cancelledEarly).rejects.toBeInstanceOf(LookupCancelled);
    expect(before.dispatched).toBe('no');
    reset();
    standin.handle(() => undefined);
    const after = { bytes: 0, dispatched: 'no' as LookupDispatchState };
    const late = new AbortController();
    const cancelledLate = createLookupTransport(standinDeps()).send({ destination: destination(), parameters: request.parameters, signal: late.signal, read: after });
    await expect.poll(() => standin.requests.length).toBeGreaterThan(0);
    late.abort();
    await expect(cancelledLate).rejects.toBeInstanceOf(LookupCancelled);
    expect(after.dispatched).toBe('yes');
  });

  it('asks before the dispatch once the connection is verified and before anything of the request is written, and writes nothing when that refuses', async () => {
    reset();
    const refusal = new Error('the person may not send this');
    const read = { bytes: 0, dispatched: 'no' as LookupDispatchState };
    const [secured, started] = [standin.secured.count, standin.started.count];
    const seen: unknown[] = [];
    const beforeDispatch = async (): Promise<void> => {
      await expect.poll(() => standin.secured.count).toBe(secured + 1);
      // long enough for anything written with the connection to have arrived
      await new Promise((resolve) => setTimeout(resolve, 100));
      seen.push(read.dispatched, standin.started.count - started);
      throw refusal;
    };
    await expect(createLookupTransport(standinDeps()).send({ destination: destination(), parameters: request.parameters, signal: new AbortController().signal, read, beforeDispatch })).rejects.toBe(refusal);
    expect(seen).toEqual(['no', 0]);
    expect([read.dispatched, standin.started.count - started]).toEqual(['no', 0]);
  });

  it('says nothing left when the connection drops while that look is still running, also once the look has passed', async () => {
    reset();
    const read = { bytes: 0, dispatched: 'no' as LookupDispatchState };
    const [secured, started] = [standin.secured.count, standin.started.count];
    let pass: () => void = () => undefined;
    let passed = false;
    const beforeDispatch = async (): Promise<void> => {
      await expect.poll(() => standin.secured.count).toBe(secured + 1);
      standin.drop();
      await new Promise<void>((resolve) => (pass = resolve));
      passed = true;
    };
    expect(await createLookupTransport(standinDeps()).send({ destination: destination(), parameters: request.parameters, signal: new AbortController().signal, read, beforeDispatch })).toEqual({ status: 'unavailable', code: 'connect-failed' });
    pass();
    await expect.poll(() => passed).toBe(true);
    await new Promise((resolve) => setImmediate(resolve));
    expect([read.dispatched, standin.started.count - started]).toEqual(['no', 0]);
  });

  it('leaves it unknown when the connection is up and a cancel lands before the write is flushed', async () => {
    reset();
    const stop = new AbortController();
    let held: LookupDispatchState = 'no';
    // the cancel is raised at the very moment the connection is marked up, before the request can be flushed
    const state = {
      bytes: 0,
      get dispatched(): LookupDispatchState {
        return held;
      },
      set dispatched(next: LookupDispatchState) {
        held = next;
        if (next === 'unknown') stop.abort();
      },
    };
    const pending = createLookupTransport(standinDeps()).send({ destination: destination(), parameters: request.parameters, signal: stop.signal, read: state });
    await expect(pending).rejects.toBeInstanceOf(LookupCancelled);
    expect(state.dispatched).toBe('unknown');
  });
});
