import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createAccountService } from './account-service.js';

const ID = '0190a000-0000-7000-8000-000000000001';
const ACCOUNT = { id: ID, issuer: 'https://idp.example.test', subject: 'sample', login_name: null, break_glass: false, display_name: 'Sample Person', role: 'viewer', status: 'active', updated_at: new Date() };

/** A service over one active account, whose COMMIT does what the test says. */
function serviceWhoseCommit(commit: () => Promise<{ command?: string; rows: never[] }>) {
  const query = (text: string) => {
    if (text === 'COMMIT') return commit();
    return Promise.resolve({ rowCount: 1, rows: text.startsWith('SELECT id, issuer') ? [ACCOUNT] : [] });
  };
  const pool = { connect: () => Promise.resolve({ query, release: () => undefined }) } as unknown as pg.Pool;
  return createAccountService({ pool, writer: { record: () => Promise.resolve() }, newId: () => ID, mode: 'sso' });
}

describe('a change whose COMMIT was sent', () => {
  it.each([
    ['is lost with the connection', () => Promise.reject(new Error('Connection terminated unexpectedly'))],
    ['answers with no command', () => Promise.resolve({ rows: [] })],
  ])('is not said to have failed when the answer %s', async (_name, commit) => {
    await expect(serviceWhoseCommit(commit).disable({ by: 'id', value: ID })).resolves.toEqual({ kind: 'unconfirmed' });
  });

  it('failed when the database answers that it rolled back', async () => {
    await expect(serviceWhoseCommit(() => Promise.resolve({ command: 'ROLLBACK', rows: [] })).disable({ by: 'id', value: ID })).rejects.toThrow('the transaction was not committed');
  });
});
