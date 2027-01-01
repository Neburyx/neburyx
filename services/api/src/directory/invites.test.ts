import { rmSync } from 'node:fs';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { UserInvitesStore } from '@neburyx/contracts';
import { buildApp } from '../app.js';
import { createCursorCodec } from '../gate/cursor/codec.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditSink, Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { hiddenMapping } from '../testing/hidden-types-fixtures.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { makeWebRoot } from '../testing/web-root.js';
import { invitesPage } from './invites.js';

const principal = { id: '0192f000-0000-7000-8000-000000000001', role: 'administrator', grantsVersion: 1 } as unknown as Principal;
const store: UserInvitesStore = {
  issue: async () => { throw new Error('not used'); },
  revoke: async () => 'unknown',
  recover: async () => { throw new Error('not used'); },
  list: async () => ({ invites: [{ id: '0192f000-0000-7000-8000-000000000002', at: '2026-10-30 10:00:00+00', email: 'morgan.example@example.com', signInName: 'morgan.example', role: 'viewer', issuerName: null, expiresAt: new Date('2026-10-31T10:00:00Z'), expired: false, usedAt: null }], open: 1, openRecoveryLinks: 0, older: false }),
};

describe('the page of invites', () => {
  it('releases no invite when the event cannot be written', async () => {
    const audit: AuditSink = { record: async () => Promise.reject(new Error('refused by the test')) };
    await expect(invitesPage(store, { cursors: createCursorCodec({ key: Buffer.alloc(32, 7), clock: () => 0 }), audit, logger: { warn: () => undefined } }, { principal, traceId: 't', query: {} })).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});

describe('asking for a recovery link without being an Administrator of a sign-in mode', () => {
  const signedIn: Principal = { ...LOCAL_IDENTITY.principal, id: principal.id, role: 'administrator', grantsVersion: 1, grants: [] };

  it.each([
    ['the local workspace with no sign-in mode', undefined, { ...signedIn, grantsVersion: undefined }, 403],
    ['an Investigator', { mode: 'user_based' as const }, { ...signedIn, role: 'investigator' as const }, 403],
    ['no session', { mode: 'user_based' as const }, undefined, 401],
  ])('refuses %s before the account is looked at', async (_name, auth, person, status) => {
    const webRoot = makeWebRoot();
    const asked: unknown[] = [];
    const guard = sessionGuard();
    const seams = communitySeams();
    const resolve = async () => person;
    const app = await buildApp({
      server: guard.server,
      identity: { ...guard.identity, userInvites: () => ({ ...store, recover: async (request) => { asked.push(request); return { outcome: 'refused', refusal: 'unknown-person' }; } }) },
      store: memoryStoreWith({ sources: [] }),
      mapping: hiddenMapping(undefined, auth),
      webRoot,
      logger: createLogger({ write: () => undefined }),
      seams: { ...seams, policy: createRolePolicy(), principals: { resolve, current: resolve, again: resolve } },
    });
    try {
      for (const verb of ['reset-password', 'reset-mfa']) {
        const answer = await app.inject({ method: 'POST', url: `/v1/admin/users/${principal.id}/${verb}`, payload: {}, headers: { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
        expect(answer.statusCode, answer.body).toBe(status);
      }
      expect(asked).toEqual([]);
    } finally {
      await app.close();
      rmSync(webRoot, { recursive: true, force: true });
    }
  });
});
