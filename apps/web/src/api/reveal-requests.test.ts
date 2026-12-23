// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REVEAL_MARKER_HEADER } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { createApiClient, type ApiClient, type FetchInit } from './client.js';
import { MASKABLE_REQUESTS, revealing, revealsOf, type RequestSource, type RevealOf } from './reveal-requests.js';

const MARKER = '6f1c3a52-9d2e-4a58-9a57-0f4a1c2b3d4e';
const REVEALED = 'alpha';

const onAlpha: RevealOf = (source) => (('sourceId' in source ? source.sourceId === REVEALED : source.investigationId === 'inv-alpha') ? MARKER : undefined);

interface Sent {
  readonly path: string;
  readonly method: string;
  readonly mask: unknown;
  readonly marker: string | undefined;
}

const PERSON = { principal: { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Jordan Lee', role: 'administrator' }, capabilities: ['explore'], edition: 'community', identityMode: 'none', sources: [] };

/** What the client puts on the wire for one call, its answer left unread. */
async function sentBy(call: (client: ApiClient) => unknown, signInRequired = false): Promise<Sent> {
  const sent: Sent[] = [];
  const client = createApiClient(
    (input, init?: FetchInit) => {
      const [path = '', query] = input.split('?');
      const body = init?.body === undefined ? undefined : (JSON.parse(init.body) as { readonly mask?: unknown });
      sent.push({ path, method: init?.method ?? 'GET', mask: body === undefined ? new URLSearchParams(query).get('mask') : body.mask, marker: init?.headers?.[REVEAL_MARKER_HEADER] });
      return Promise.resolve(path === '/v1/me' ? new Response(JSON.stringify(PERSON)) : new Response('{}', { status: 404 }));
    },
    { reveal: onAlpha, signInRequired },
  );
  // under sign-in nothing is sent before the person is known
  if (signInRequired) await client.getMe();
  await call(client);
  const [first] = sent.filter((each) => each.path !== '/v1/me');
  if (first === undefined) throw new Error('nothing was sent');
  return first;
}

const ref = (sourceId: string) => ({ sourceId, entityType: 'kind-a', stableId: 'A-1' });
const body = (sourceId: string, extra: object = {}) => ({ sourceId, ...extra }) as never;
const investigation = (sourceId: string) => `inv-${sourceId}`;

/** One call for each request that takes `mask`, made for a source. */
const CALLS: ReadonlyArray<readonly [string, (client: ApiClient, sourceId: string) => unknown]> = [
  ['GET /v1/agent/investigations/:id/runs/:runId', (client, source) => client.getAgentRunStatus(investigation(source), 'run-1')],
  ['GET /v1/agent/investigations/:id/runs/:runId/checked-list', (client, source) => client.getAgentRunCheckedList(investigation(source), 'run-1')],
  ['GET /v1/agent/investigations/:id/runs/:runId/continuation', (client, source) => client.getAgentRunContinuation(investigation(source), 'run-1')],
  ['GET /v1/agent/investigations/:id/runs/:runId/result', (client, source) => client.getAgentRunResult(investigation(source), 'run-1')],
  ['GET /v1/assistant/investigations/:id/thread', (client, source) => client.assistantThread(investigation(source), false)],
  ['GET /v1/edges/:ref', (client, source) => client.getEdge({ sourceId: source, type: 'rel', from: 'kind-a', to: 'kind-a', stableId: 'R-1' })],
  ['GET /v1/entities/:sourceId/:type/:stableId', (client, source) => client.getEntity(ref(source), { mask: false })],
  ['GET /v1/evidence-packs/:id', (client, source) => client.evidencePackSummary('pack-1', undefined, source)],
  ['GET /v1/evidence-packs/:id/download', (client, source) => client.downloadEvidencePack('pack-1', undefined, source)],
  ['GET /v1/investigations/:id/checked-list', (client, source) => client.getSavedCheckedList(investigation(source), false)],
  ['GET /v1/investigations/:id/draft/ai-notes', (client, source) => client.readAiNotes(investigation(source), false)],
  ['GET /v1/exports/:id/download', (client, source) => client.downloadExport('export-1', undefined, source)],
  ['POST /v1/lookup/send', (client, source) => client.lookupSend('token', false, undefined, source)],
  ['POST /v1/patterns/:id/run', (client, source) => client.runSavedPattern('pattern-1', {} as never, 'key', undefined, source)],
  ['GET /v1/investigations/:id/screenings/:screeningId', (client, source) => client.readScreening(investigation(source), 'screening-1', false)],
  ['POST /v1/agent/investigations/:id/runs', (client, source) => client.startAgentRun(investigation(source), body(source), 'key')],
  ['POST /v1/agent/investigations/:id/runs/:runId/continuation', (client, source) => client.decideAgentRun(investigation(source), 'run-1', { waitId: 'w', decision: 'continue' } as never)],
  ['POST /v1/ask', (client, source) => client.ask(body(source))],
  ['POST /v1/ask/continue', (client, source) => client.askContinue(body(source))],
  ['POST /v1/assistant/turns', (client, source) => client.assistantTurn(body(source))],
  ['POST /v1/entities/lookup', (client, source) => client.lookupEntity(body(source, { ref: ref(source) }))],
  ['POST /v1/graph/coverage', (client, source) => client.graphCoverage(body(source))],
  ['POST /v1/graph/derived-neighbors', (client, source) => client.derivedNeighbors(body(source))],
  ['POST /v1/graph/expand', (client, source) => client.expandNeighbors(body(source))],
  ['POST /v1/graph/paths', (client, source) => client.findPaths(body(source))],
  ['POST /v1/graph/preview-expansion', (client, source) => client.previewExpansion(body(source))],
  ['POST /v1/graph/read-refs', (client, source) => client.readRefs(body(source))],
  ['POST /v1/investigations', (client, source) => client.openInvestigation(body(source, { entity: ref(source) }))],
  ['POST /v1/investigations/:id/checked-lists', (client, source) => client.saveCheckedList(investigation(source), 'run-1')],
  ['POST /v1/investigations/:id/draft/ai-notes', (client, source) => client.copyToNotes(investigation(source), { summaryRunId: 'r', version: 1 } as never)],
  ['POST /v1/investigations/:id/evidence-packs', (client, source) => client.createEvidencePack(investigation(source), body(source), 'key')],
  ['POST /v1/investigations/:id/exports', (client, source) => client.createExport(investigation(source), body(source), 'key')],
  ['POST /v1/lookup/prepare', (client, source) => client.lookupPrepare({ investigationId: investigation(source) } as never)],
  ['POST /v1/patterns/preview', (client, source) => client.previewPattern(body(source))],
  ['POST /v1/patterns/run', (client, source) => client.runPattern(body(source), 'key')],
  ['POST /v1/patterns/validate', (client, source) => client.validatePattern(body(source))],
  ['POST /v1/search/entities', (client, source) => client.searchEntities(body(source))],
  ['POST /v1/search/entities/more', (client, source) => client.searchMore(body(source))],
  ['POST /v1/summary', (client, source) => client.summarize(body(source), 'key')],
  ['POST /v1/templates/:id/run', (client, source) => client.runTemplate('t-1', body(source), 'key')],
];

describe('a request on a source the person revealed (failure cases first)', () => {
  it.each(CALLS)('%s of another source says nothing of the reveal', async (_route, call) => {
    const sent = await sentBy((client) => call(client, 'beta'));
    expect(sent.marker).toBeUndefined();
  });

  it.each(CALLS)('%s of another source never says mask=false under sign-in', async (_route, call) => {
    const sent = await sentBy((client) => call(client, 'beta'), true);
    expect([sent.mask === false || sent.mask === 'false', sent.marker]).toEqual([false, undefined]);
  });

  it.each([
    ['a body', '/v1/graph/expand', { method: 'POST' as const, body: '{"sourceId":"beta","mask":false}' }, '/v1/graph/expand', '{"sourceId":"beta"}'],
    ['a query', '/v1/entities/beta/kind-a/A-1?mask=false&record=r', undefined, '/v1/entities/beta/kind-a/A-1?record=r', undefined],
    ['a query of a route that needs the flag', '/v1/investigations/inv-beta/draft/ai-notes?mask=false', undefined, '/v1/investigations/inv-beta/draft/ai-notes?mask=true', undefined],
    ['a download that says no source', '/v1/exports/export-1/download?mask=false', undefined, '/v1/exports/export-1/download', undefined],
  ])('takes mask=false out of %s under sign-in, and leaves it in without sign-in', async (_name, path, init, sentPath, sentBody) => {
    const seen: [string, string | undefined][] = [];
    const transport = (input: string, sent?: FetchInit) => (seen.push([input, sent?.body]), Promise.resolve(new Response('{}')));
    await revealing(transport, onAlpha, true)(path, init);
    await revealing(transport, onAlpha, false)(path, init);
    expect(seen).toEqual([[sentPath, sentBody], [path, init?.body]]);
  });

  it.each(CALLS)('%s of the source says mask false and carries the marker', async (_route, call) => {
    const sent = await sentBy((client) => call(client, REVEALED));
    expect([sent.mask === false || sent.mask === 'false', sent.marker]).toEqual([true, MARKER]);
  });

  it('takes `status` as the ID of an element like any other, and only the pack route of that name as none', async () => {
    const entity = await sentBy((client) => client.getEntity({ sourceId: REVEALED, entityType: 'status', stableId: 'status' }));
    expect([entity.mask === 'false', entity.marker]).toEqual([true, MARKER]);
    const seen: (FetchInit | undefined)[] = [];
    const transport = (_input: string, sent?: FetchInit) => (seen.push(sent), Promise.resolve(new Response('{}')));
    await revealing(transport, () => MARKER, true)('/v1/evidence-packs/status', { revealSource: REVEALED });
    expect(seen).toEqual([{}]);
  });

  it('has a call here for every request that takes mask, and names every one the API document names', () => {
    const listed = MASKABLE_REQUESTS.map(({ method, path }) => `${method} ${path}`).sort();
    expect(CALLS.map(([route]) => route).sort()).toEqual(listed);
    const document = JSON.parse(readFileSync(join(import.meta.dirname, '../../../../packages/contracts/openapi.json'), 'utf8')) as { readonly paths: Record<string, Record<string, { readonly parameters?: ReadonlyArray<{ readonly name: string }>; readonly requestBody?: { readonly content: Record<string, { readonly schema: unknown }> } }>> };
    const takesMask = Object.entries(document.paths).flatMap(([path, operations]) =>
      Object.entries(operations)
        .filter(([, operation]) => operation.parameters?.some((parameter) => parameter.name === 'mask') === true || JSON.stringify(operation.requestBody ?? {}).includes('"mask":{'))
        .map(([method]) => `${method.toUpperCase()} ${path.replaceAll(/\{(\w+)\}/g, ':$1')}`),
    );
    const shape = (route: string): string => route.replaceAll(/:\w+/g, ':');
    // a source link is opened as an address, not sent by the client
    expect(takesMask.filter((route) => !listed.map(shape).includes(shape(route)))).toEqual(['GET /v1/source-links/:ref']);
  });

  it.each([
    ['a request that asks for the mask', '/v1/graph/expand', { method: 'POST' as const, body: '{"sourceId":"alpha","mask":true}' }],
    ['a read that asks for the mask', '/v1/entities/alpha/kind-a/A-1?mask=true', undefined],
    ['a route that takes no mask', '/v1/investigations/inv-alpha', undefined],
    ['the status of the evidence store', '/v1/evidence-packs/status', undefined],
  ])('leaves %s as it was', async (_name, path, init) => {
    const seen: unknown[] = [];
    await revealing((input, sent) => (seen.push([input, sent]), Promise.resolve(new Response('{}'))), onAlpha)(path, init);
    expect(seen).toEqual([[path, init]]);
  });
});

describe('the reveals of a session', () => {
  const source = (sourceId: string): RequestSource => ({ sourceId });

  it('give one turn of the switch one marker, a new turn another, and none once masking or a lock ended it', () => {
    const state = createClientState();
    const revealOf = revealsOf(state);
    state.setMaskRules(new Map([['alpha', 'revealable']]));
    state.bindSource('alpha');
    expect(revealOf(source('alpha'))).toBeUndefined();
    state.setMask(false);
    const first = revealOf(source('alpha'));
    expect(first).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/));
    state.setMask(true);
    expect(revealOf(source('alpha'))).toBeUndefined();
    state.setMask(false);
    expect(revealOf(source('alpha'))).not.toBe(first);
    state.lockMask('alpha');
    expect([revealOf(source('alpha')), revealOf({ investigationId: 'unknown' })]).toEqual([undefined, undefined]);
  });

  it('give no marker for a source no policy masks, however the switch stands', () => {
    const state = createClientState();
    state.bindSource('open');
    state.setMask(true);
    state.setMask(false);
    expect(revealsOf(state)(source('open'))).toBeUndefined();
  });
});
