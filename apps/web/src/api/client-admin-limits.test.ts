import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type Fetcher } from './client.js';

const body = { sourceId: 'demo', limits: { maxHops: 2 }, expectedVersion: 3 };
const answering = (sourceId: string) => vi.fn<Fetcher>(async () => new Response(JSON.stringify({ sourceId, version: 4 })));

describe('a save of the limits of a source', () => {
  it('sends only what it is given, as a PUT', async () => {
    const fetcher = answering('demo');
    expect(await createApiClient(fetcher).putAdminLimits(body)).toEqual({ ok: true, value: { sourceId: 'demo', version: 4 } });
    const [path, init] = fetcher.mock.calls[0] ?? [];
    expect(path).toBe('/v1/admin/policies/limits');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual(body);
  });

  it('refuses an answer about another source', async () => {
    expect(await createApiClient(answering('other')).putAdminLimits(body)).toMatchObject({ ok: false, failure: { code: 'SCHEMA_MISMATCH' } });
  });
});
