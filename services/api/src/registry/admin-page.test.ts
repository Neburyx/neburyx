import { expect, it } from 'vitest';
import { ADMIN_SOURCES_LIMIT } from '@neburyx/contracts';
import { createCursorCodec } from '../gate/cursor/codec.js';
import { adminPage } from './admin-page.js';

it('filters before paging and discards the continuation when the visible set or person changes', () => {
  const ids = Array.from({ length: ADMIN_SOURCES_LIMIT + 1 }, (_, i) => `graph-${String(i).padStart(3, '0')}`);
  const principal = {
    id: '0192f000-0000-7000-8000-000000000002',
    displayName: 'Synthetic administrator',
    role: 'administrator' as const,
    grantsVersion: 2,
    grants: ids.map((sourceId) => ({ sourceId, viewSensitive: false })),
  };
  const codec = createCursorCodec({ key: Buffer.alloc(32, 1), clock: Date.now });
  const first = adminPage(principal, [...ids, 'graph-000a'].reverse(), codec, undefined);
  expect(first.ids).toEqual(ids.slice(0, ADMIN_SOURCES_LIMIT));
  const token = first.nextCursor;
  if (token === null) throw new Error('a second page is expected');
  expect(adminPage(principal, ids, codec, token)).toEqual({ ids: ids.slice(ADMIN_SOURCES_LIMIT), nextCursor: null });
  expect(() => adminPage(principal, ids.slice(1), codec, token)).toThrow();
  expect(() => adminPage({ ...principal, grantsVersion: 3 }, ids, codec, token)).toThrow();
  expect(() => adminPage({ ...principal, id: '0192f000-0000-7000-8000-000000000003' }, ids, codec, token)).toThrow();
});
