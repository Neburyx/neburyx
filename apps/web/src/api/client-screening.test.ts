import { describe, expect, it } from 'vitest';
import { ERROR_TABLE } from '@neburyx/contracts';
import { createApiClient, type Fetcher } from './client.js';
import { element, ID, result } from '../screening/screening-fixtures.js';

function once(body: unknown, status = 200): { readonly fetcher: Fetcher; readonly asked: string[] } {
  const asked: string[] = [];
  return { asked, fetcher: async (path) => (asked.push(path), new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) };
}

describe('readScreening', () => {
  it('reads one screening of an investigation, with the masking only when it is on', async () => {
    const body = result([element('a')]);
    const plain = once(body);
    expect(await createApiClient(plain.fetcher).readScreening('inv 1', ID, false)).toEqual({ ok: true, value: body });
    expect(plain.asked).toEqual([`/v1/investigations/inv%201/screenings/${ID}`]);
    const masked = once(body);
    await createApiClient(masked.fetcher).readScreening('inv-1', ID, true);
    expect(masked.asked).toEqual([`/v1/investigations/inv-1/screenings/${ID}?mask=true`]);
  });

  it('does not use the browser\'s cache, so each read reaches the server\'s checks', async () => {
    let init: RequestInit | undefined;
    const fetcher: Fetcher = async (_path, given) => ((init = given), new Response(JSON.stringify(result([element('a')])), { status: 200, headers: { 'content-type': 'application/json' } }));
    await createApiClient(fetcher).readScreening('inv-1', ID, false);
    expect(init?.cache).toBe('no-store');
  });

  it('refuses a result that does not parse, such as one that holds a value of a list entry', async () => {
    const body = result([element('a')]);
    const bad = { ...body, elements: [{ ...body.elements[0], value: 'a name' }] };
    expect(await createApiClient(once(bad).fetcher).readScreening('inv-1', ID, false)).toMatchObject({ ok: false, failure: { code: 'SCHEMA_MISMATCH' } });
  });

  it('answers a screening that is gone, another person\'s or expired as one failure', async () => {
    const failure = { error: { code: 'NOT_FOUND', message: ERROR_TABLE.NOT_FOUND.message, retryable: false, traceId: 't1' } };
    expect(await createApiClient(once(failure, 404).fetcher).readScreening('inv-1', ID, false)).toMatchObject({ ok: false, failure: { code: 'NOT_FOUND' } });
  });
});
