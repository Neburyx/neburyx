import type { AskNarrowedSearchRun, AskRunner, ExtensionRequest, ProfileExtension } from '@neburyx/contracts';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { searchExactTemplate } from '../gate/templates/search-exact.js';
import { currentReadOrigin } from '../seams/read-origin.js';
import { startSearchApp } from '../testing/search-app.js';
import { markAskRunner } from './ai-reads.js';

const URL_OF_ROUTE = '/v1/probe';
const extensionOf = (handler: (request: ExtensionRequest) => Promise<unknown>): ProfileExtension => ({ name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: URL_OF_ROUTE, permission: 'principal', responseSchema: z.unknown(), handler }] }] });

const refused: AskNarrowedSearchRun = { status: 'refused', refusal: { code: 'NOT_FOUND' } };

describe('the members of the runner a handler is given', () => {
  it('has the narrowed search and the searchable properties, both answering through the application as the caller of the request', async () => {
    let described: unknown;
    let narrowed: unknown;
    const { app, events } = await startSearchApp({
      appOptions: {
        previewOn: true,
        extension: extensionOf(async (request) => {
          const runner = request.askRunner?.({ sourceId: 'demo', mask: false });
          described = await runner?.searchableProperties?.();
          narrowed = await runner?.searchNarrowed?.({ params: { entityTypes: ['widget'], text: 'W-001' }, narrow: { group: 'exact' } });
          return 'ok';
        }),
      },
    });
    expect((await app.inject({ url: URL_OF_ROUTE })).statusCode).toBe(200);
    expect(described).toMatchObject({ status: 'ok' });
    expect(narrowed).toMatchObject({ status: 'ok', result: { narrowed: { group: 'exact' } } });
    expect(events.filter((event) => event.action === searchExactTemplate.auditAction && event.result === 'success')).toHaveLength(1);
    await app.close();
  });
});

describe('the marking of the members of a runner', () => {
  const base: AskRunner = { run: () => Promise.reject(new Error('not used')) };

  it('runs a narrowed search and the list of searchable properties as AI reads, and gives neither unless the runner has it', async () => {
    const seen: string[] = [];
    const marked = markAskRunner(() => ({ ...base, searchNarrowed: async () => (seen.push(currentReadOrigin()), refused), searchableProperties: async () => (seen.push(currentReadOrigin()), { status: 'refused', refusal: { code: 'NOT_FOUND' } }) }));
    const runner = marked({ sourceId: 'demo', mask: false });
    await runner.searchNarrowed?.({ params: { entityTypes: ['widget'], text: 'x' }, narrow: { group: 'exact' } });
    await runner.searchableProperties?.();
    expect(seen).toEqual(['ai', 'ai']);
    expect(currentReadOrigin()).toBe('manual');
    const plain = markAskRunner(() => base)({ sourceId: 'demo', mask: false });
    expect(plain.searchNarrowed).toBeUndefined();
    expect(plain.searchableProperties).toBeUndefined();
    expect(plain.resume).toBeUndefined();
  });

  it('takes no actor: the members have no argument that names a caller', () => {
    const marked = markAskRunner(() => ({ ...base, searchableProperties: async () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) }))({ sourceId: 'demo', mask: false });
    expect(marked.searchableProperties?.length).toBe(0);
    expect(marked.searchNarrowed).toBeUndefined();
  });
});
