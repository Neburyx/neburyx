import { describe, expect, it } from 'vitest';
import type { AgentRunEntry, StoreContext } from '@neburyx/contracts';
import { createPgAgentRunStore } from './pg-run-store.js';

const CONTEXT: StoreContext = { databaseUrl: 'postgres://app.example.test/neburyx', poolSize: 1, connectionTimeoutMs: 1, statementTimeoutMs: 1, queryTimeoutMs: 1, newId: () => 'run-1', onConnectionError: () => undefined };
const ENTRY: AgentRunEntry = { stepId: 'step-1', stepKey: 'look', tool: 'a_tool', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 1, timeMs: 1 }, references: ['ref-1'] };

/** A pool of one connection that records each statement by its first word, and the look where it was asked. */
function rig() {
  const sent: string[] = [];
  const pool = {
    connect: () => {
      sent.push('connected');
      return Promise.resolve({
        query: (text: string) => {
          sent.push(text.trim().split(/\s+/)[0] ?? '');
          return Promise.resolve({ rows: [{ id: 'run-1' }], command: text });
        },
        release: () => undefined,
      });
    },
    query: () => Promise.resolve({ rows: [], command: '' }),
    end: () => Promise.resolve(),
    on: () => undefined,
  };
  const store = createPgAgentRunStore(CONTEXT, { createPool: () => pool as never });
  return { sent, store };
}

type Store = ReturnType<typeof rig>['store'];
const WRITES: readonly (readonly [string, (store: Store, look: () => Promise<void>) => Promise<boolean>])[] = [
  ['an entry of the record', (store, look) => store.appendEntry('run-1', 'copy-a', ENTRY, look)],
  ['the leads', (store, look) => store.setLeads('run-1', 'copy-a', [], look)],
  ['an amended end', (store, look) => store.amendEnd('run-1', 'copy-a', 'finished', undefined, look)],
  ['the final state', (store, look) => store.finalize('run-1', 'copy-a', { state: 'finished', cause: undefined, clearRecord: false, expiresInMs: 1, summary: [], usage: { reads: 0, steps: 0, rows: 0, refusedSteps: 0, modelCalls: 0, completedCalls: 0 } }, look)],
];

describe.each(WRITES)('a look that lets %s of a run stand', (_, write) => {
  it('is asked inside the transaction of the write, on the connection it waited for', async () => {
    const { sent, store } = rig();
    expect(await write(store, () => Promise.resolve(void sent.push('looked')))).toBe(true);
    expect(sent).toEqual(['connected', 'BEGIN', 'UPDATE', 'looked', 'COMMIT']);
  });

  it('keeps nothing when it rejects', async () => {
    const { sent, store } = rig();
    await expect(write(store, () => Promise.reject(new Error('changed')))).rejects.toThrow();
    expect(sent).toEqual(['connected', 'BEGIN', 'UPDATE', 'ROLLBACK']);
  });
});
