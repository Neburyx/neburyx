/** A COMMIT that did not answer `COMMIT`: nothing of the transaction may be taken as stored. */
export class TransactionNotCommittedError extends Error {
  /** The database answered `ROLLBACK`, so it is known that nothing was stored; otherwise the outcome is unknown. */
  readonly rolledBack: boolean;

  constructor(command: string | undefined) {
    super('the transaction was not committed');
    this.name = 'TransactionNotCommittedError';
    this.rolledBack = command === 'ROLLBACK';
  }
}

/** Commits the transaction of a connection, and rejects when the database did not commit it: PostgreSQL answers the COMMIT of an aborted transaction with the command `ROLLBACK` and no error. */
export async function commitTransaction(client: { query(text: string): Promise<{ readonly command?: string }> }): Promise<void> {
  const { command } = await client.query('COMMIT');
  if (command !== 'COMMIT') throw new TransactionNotCommittedError(command);
}
