import { describe, expect, it } from 'vitest';
import type { UserInvitesStore } from '@neburyx/contracts';
import { createCursorCodec } from '../gate/cursor/codec.js';
import type { AuditSink, Principal } from '../seams/seams.js';
import { invitesPage } from './invites.js';

const principal = { id: '0192f000-0000-7000-8000-000000000001', role: 'administrator', grantsVersion: 1 } as unknown as Principal;
const store: UserInvitesStore = {
  issue: async () => { throw new Error('not used'); },
  revoke: async () => 'unknown',
  recover: async () => { throw new Error('not used'); },
  list: async () => ({ invites: [{ id: '0192f000-0000-7000-8000-000000000002', at: '2026-10-30 10:00:00+00', email: 'morgan.example@example.com', signInName: 'morgan.example', role: 'viewer', issuerName: null, expiresAt: new Date('2026-10-31T10:00:00Z'), expired: false, usedAt: null }], open: 1, older: false }),
};

describe('the page of invites', () => {
  it('releases no invite when the event cannot be written', async () => {
    const audit: AuditSink = { record: async () => Promise.reject(new Error('refused by the test')) };
    await expect(invitesPage(store, { cursors: createCursorCodec({ key: Buffer.alloc(32, 7), clock: () => 0 }), audit, logger: { warn: () => undefined } }, { principal, traceId: 't', query: {} })).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
  });
});
