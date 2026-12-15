import type { SignInRequest } from '@neburyx/contracts';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createHashingQueue } from '../password/hashing-queue.js';
import type { PasswordChange } from './change.js';
import { passwordChangeRoute } from './route.js';

/** The route where the account can no longer be read, and what `personOf` then says of the session. */
function routeWithoutAccount(person: unknown) {
  const record = vi.fn(async () => undefined);
  // a whole pool is not needed: only the account is read, and finds nobody
  const pool = { query: async () => ({ rows: [] }) } as unknown as pg.Pool;
  const unused = vi.fn(async () => undefined);
  const local: PasswordChange = {
    pool,
    accounts: 'every', totpKey: Buffer.alloc(32),
    common: new Set(),
    hashing: createHashingQueue(),
    sessions: { issue: unused, endBy: vi.fn(async () => true), revokeAll: unused, expiryOf: unused, standingOf: unused },
    writer: { record },
    lockout: { attempts: 10, minutes: 15 },
    onLocked: unused,
  };
  const route = passwordChangeRoute(() => ({ local, https: false, sessionToken: () => 'token', personOf: async () => person, audit: { record }, onUnrecorded: () => undefined }));
  const request: SignInRequest = { method: 'POST', headers: {}, body: {}, traceId: 'tr-1', principal: { id: 'person', displayName: 'Person', role: 'viewer' } };
  return { answer: route.handler(request), record };
}

describe('a password change of an account that cannot be read', () => {
  it('is told there is no session, and nothing is recorded, where the session ended meanwhile', async () => {
    const { answer, record } = routeWithoutAccount(undefined);

    await expect(answer).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(record).not.toHaveBeenCalled();
  });

  it('is denied and recorded for a person whose session is live', async () => {
    const { answer, record } = routeWithoutAccount({ id: 'person' });

    await expect(answer).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(record).toHaveBeenCalledOnce();
  });
});
