import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApiClient, type Fetcher } from './client.js';

const PROOF = 'proof-of-this-session';
const ME = { principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Ada', role: 'investigator' }, capabilities: ['explore'], edition: 'community', identityMode: 'none', sources: [] };

interface Sent {
  readonly path: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly init: unknown;
}

function api(proofs: readonly (string | undefined)[] = [PROOF], status = 200) {
  const sent: Sent[] = [];
  let asked = 0;
  const fetcher: Fetcher = async (path, init) => {
    sent.push({ path, method: init?.method ?? 'GET', headers: init?.headers ?? {}, init });
    if (path !== '/v1/me') return new Response('{}', { status: 200 });
    const proof = proofs[Math.min(asked, proofs.length - 1)];
    asked += 1;
    return new Response(JSON.stringify(ME), { status: asked === 1 ? 200 : status, headers: proof === undefined ? {} : { 'x-neburyx-proof': proof } });
  };
  return { client: createApiClient(fetcher), sent, last: () => sent.at(-1) };
}

describe('the proof of a session', () => {
  it('goes with every change and every download once /v1/me has given it', async () => {
    const { client, last } = api();
    await client.getMe();

    const calls = [
      () => client.putPreferences({ preferences: { tour: 'skipped' } }),
      () => client.deletePattern('p', 1),
      () => client.copyPattern('p'),
      () => client.downloadExport('e'),
      () => client.downloadEvidencePack('k'),
      () => client.evidencePackSummary('k'),
    ];
    for (const call of calls) {
      await call();
      expect(last()?.headers['x-neburyx-proof'], last()?.path).toBe(PROOF);
    }
  });

  it('is added to the headers a request has of its own', async () => {
    const { client, last } = api();
    await client.getMe();

    await client.deletePattern('p', 3);

    expect(last()?.headers).toEqual({ 'if-match': '"3"', 'x-neburyx-proof': PROOF });
  });

  it('is not sent where /v1/me gives none, and requests are as they were', async () => {
    const { client, sent } = api([undefined]);
    await client.getMe();

    await client.getSources();
    await client.copyPattern('p');

    // the read of /v1/me carries the signal of its own wait
    expect(sent.map((request) => request.init)).toEqual([{ signal: expect.any(AbortSignal) }, undefined, { method: 'POST' }]);
  });

  it('follows the latest answer of /v1/me, and a failed one does not take it away', async () => {
    const newer = api([PROOF, 'another']);
    await newer.client.getMe();
    await newer.client.getMe();
    await newer.client.copyPattern('p');
    expect(newer.last()?.headers['x-neburyx-proof']).toBe('another');

    const failing = api([PROOF, undefined], 500);
    await failing.client.getMe();
    await failing.client.getMe();
    await failing.client.copyPattern('p');
    expect(failing.last()?.headers['x-neburyx-proof']).toBe(PROOF);
  });

  it('keeps the newer answer of /v1/me when an older one arrives after it', async () => {
    const held: Array<(proof: string) => void> = [];
    const sent: Array<Readonly<Record<string, string>>> = [];
    const client = createApiClient((path, init) => {
      sent.push(init?.headers ?? {});
      if (path !== '/v1/me') return Promise.resolve(new Response('{}'));
      return new Promise((resolve) => held.push((proof) => resolve(new Response(JSON.stringify(ME), { headers: { 'x-neburyx-proof': proof } }))));
    });
    const first = client.getMe();
    const second = client.getMe();
    held[1]?.('newer');
    await second;
    held[0]?.('older');
    await first;

    await client.copyPattern('p');

    expect(sent.at(-1)?.['x-neburyx-proof']).toBe('newer');
  });

  it('goes with whatever any call of the client sends', async () => {
    const { client, sent } = api();
    await client.getMe();
    const silent: string[] = [];

    for (const [name, call] of Object.entries(client)) {
      // the requests made before there is a session carry the pre-session proof, not the session's; `sessionLost` only listens
      if (name === 'getMe' || name === 'openSignIn' || name === 'signInWithPassword' || name === 'signInWithCode' || name === 'startSingleSignOn' || name === 'openLink' || name === 'finishLink' || name === 'sessionLost') continue;
      const before = sent.length;
      // the calls take ids, bodies and keys; one stand-in for each is enough to make them send
      const stand = { sourceId: 's', entityType: 't', stableId: 'i', type: 't', ref: 'r', edgeRef: 'r', refs: [], kind: 'stored', id: 'i' };
      await (call as (...given: unknown[]) => Promise<unknown>)(stand, stand, stand, stand).catch(() => undefined);
      if (sent.length === before) silent.push(name);
    }

    expect(silent).toEqual([]);
    for (const request of sent.slice(1)) expect(request.headers['x-neburyx-proof'], request.path).toBe(PROOF);
  });

  it('is kept only from an answer the client could take', async () => {
    const answers = [
      new Response(JSON.stringify(ME), { headers: { 'x-neburyx-proof': PROOF } }),
      new Response('{"principal":1}', { headers: { 'x-neburyx-proof': 'from-an-unreadable-answer' } }),
      new Response(JSON.stringify(ME), { headers: { 'x-neburyx-proof': 'from-a-cancelled-ask' } }),
    ];
    const sent: Array<Readonly<Record<string, string>>> = [];
    const cancel = new AbortController();
    const client = createApiClient((path, init) => {
      sent.push(init?.headers ?? {});
      const answer = path === '/v1/me' ? answers.shift() : new Response('{}');
      if (answers.length === 0) cancel.abort();
      return Promise.resolve(answer ?? new Response('{}'));
    });
    await client.getMe();
    await client.getMe();
    await client.getMe(cancel.signal);

    await client.copyPattern('p');

    expect(sent.at(-1)?.['x-neburyx-proof']).toBe(PROOF);
  });

  it('is never carried to another address by a redirect', async () => {
    const { client, last } = api();
    await client.getMe();

    await client.copyPattern('p');

    expect(last()?.init).toMatchObject({ redirect: 'error' });
  });

  it('cannot be missed: nothing but the client asks the server for anything', () => {
    const root = join(import.meta.dirname, '..');
    const client = readFileSync(join(root, 'api/client.ts'), 'utf8');
    // inside the client, too, only the wrapper is given what sends
    // declared, passed on, taken by the keeper and used by it once
    expect(client.match(/\btransport\b/g)).toHaveLength(4);
    expect(client.match(/\bfetch\s*\(/g)).toHaveLength(1);
    const sources = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.'));
    expect(sources.length).toBeGreaterThan(100);

    const asking = sources.filter((file) => /\bfetch\s*\(|XMLHttpRequest|sendBeacon|new EventSource|new WebSocket/.test(readFileSync(join(root, file), 'utf8')));

    expect(asking.map((file) => relative(root, join(root, file)))).toEqual(['api/client.ts']);
  });
});
