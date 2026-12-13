import { describe, expect, it } from 'vitest';
import { commitTransaction, TransactionNotCommittedError } from './transaction.js';

describe('the end of a transaction', () => {
  it('resolves once the database answers COMMIT', async () => {
    const sent: string[] = [];
    await expect(commitTransaction({ query: (text) => Promise.resolve({ command: (sent.push(text), 'COMMIT') }) })).resolves.toBeUndefined();
    expect(sent).toEqual(['COMMIT']);
  });

  it.each(['ROLLBACK', undefined])('rejects when the COMMIT answers %s', async (command) => {
    const answered = commitTransaction({ query: () => Promise.resolve(command === undefined ? {} : { command }) });
    await expect(answered).rejects.toBeInstanceOf(TransactionNotCommittedError);
    await expect(answered).rejects.toMatchObject({ rolledBack: command === 'ROLLBACK' });
  });

  it('passes on the failure of a COMMIT the database refused', async () => {
    await expect(commitTransaction({ query: () => Promise.reject(new Error('refused')) })).rejects.toThrow('refused');
  });
});
