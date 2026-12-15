import type pg from 'pg';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalAccount } from '../local-sign-in/accounts.js';
import { createHashingQueue, type HashingQueue } from '../password/hashing-queue.js';
import { verifyPassword } from '../password/password-hash.js';
import { changePassword, type PasswordChange } from './change.js';

vi.mock('../password/password-hash.js', () => ({ verifyPassword: vi.fn(async () => true), hashPassword: vi.fn(async () => 'new-hash') }));

/** The account as the request met it, before it waited to hash. */
const MET: LocalAccount = { userId: 'person', role: 'viewer', passwordHash: 'hash', totpSecret: Buffer.alloc(0), enrolled: true, locked: false, lockedForMs: 0, credentialVersion: 1 };
/** What the one read after the wait finds. */
type Standing = { readonly credentialVersion: number; readonly lockedForMs: number } | undefined;
const LOCKED: Standing = { credentialVersion: 1, lockedForMs: 60_000 };
const OPEN: Standing = { credentialVersion: 1, lockedForMs: 0 };

const GAVE_UP: HashingQueue = { run: async () => ({ ok: false, reason: 'busy' }) };

function changeAfterWaiting(hashing: HashingQueue, standingOf: () => Promise<Standing>, signal?: AbortSignal) {
  // the check before the factors is the session store's one read: any other query, or a transaction, fails here
  const pool = {} as pg.Pool;
  const unused = vi.fn(async () => undefined);
  const change: PasswordChange = {
    pool,
    accounts: 'every', totpKey: Buffer.alloc(32),
    common: new Set(),
    hashing,
    sessions: { issue: unused, endBy: vi.fn(async () => true), revokeAll: unused, expiryOf: unused, standingOf },
    writer: { record: unused },
    lockout: { attempts: 10, minutes: 15 },
    onLocked: unused,
  };
  const request = { currentPassword: 'a synthetic phrase of some length', code: '123456', newPassword: 'a different synthetic phrase altogether' };
  return changePassword(change, MET, request, { userId: 'person', role: 'viewer', sessionToken: 'token', traceId: 'tr-1', ...(signal === undefined ? {} : { signal }) });
}

beforeEach(() => vi.clearAllMocks());

describe.each([
  ['gets its place to hash', createHashingQueue()],
  ['gives up waiting', GAVE_UP],
])('a password change that %s', (_, hashing) => {
  it('is told of a lock that landed just before the read, and checks no factor', async () => {
    let standing = OPEN;
    const landing: HashingQueue = {
      run: (work, signal) => {
        standing = LOCKED;
        return hashing.run(work, signal);
      },
    };

    await expect(changeAfterWaiting(landing, async () => standing)).rejects.toMatchObject({ code: 'RATE_LIMITED', reason: 'locked', retryAfterMs: 60_000 });
    expect(verifyPassword).not.toHaveBeenCalled();
  });

  it.each([
    ['the session or account is over', undefined],
    ['the credentials moved on', { credentialVersion: 2, lockedForMs: 0 }],
  ])('is told its session is over where %s, and checks no factor', async (__, standing) => {
    await expect(changeAfterWaiting(hashing, async () => standing)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(verifyPassword).not.toHaveBeenCalled();
  });
});

describe('a password change whose caller leaves while it is read again', () => {
  it('checks no factor, writes nothing and gives its place back', async () => {
    const queue = createHashingQueue({ atOnce: 1, waiting: 0, waitMs: 10 });
    const gone = new AbortController();
    const leaving = async () => {
      gone.abort();
      return OPEN;
    };

    await expect(changeAfterWaiting(queue, leaving, gone.signal)).rejects.toMatchObject({ code: 'RATE_LIMITED', reason: 'busy' });

    expect(verifyPassword).not.toHaveBeenCalled();
    await expect(queue.run(async () => 'free')).resolves.toEqual({ ok: true, value: 'free' });
  });
});
