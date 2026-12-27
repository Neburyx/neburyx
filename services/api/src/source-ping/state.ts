import type { PingStateChange } from '../db/source-checks-repository.js';
import { RulesRefusal } from '../errors.js';
import type { MappingModel } from '../mapping/model.js';
import { identityHashOf } from '../registry/identity-hash.js';
import type { PingResult } from './ping.js';

export interface PingStateStore {
  applyPingState(change: PingStateChange): Promise<boolean>;
}

export interface PingStateLogger {
  warn(fields: object, message: string): void;
}

/** What the state write needs to know about the running process: the mapping it runs. */
export interface PingStateContext {
  readonly mapping: MappingModel;
}

/**
 * Writes the state each ping implies for its source; a skipped ping implies none, and neither does one whose write the recorded type rules refuse. A write that fails is logged once with the
 * source ID and does not stop the others; the next run tries again.
 */
export async function applyPingResults(store: PingStateStore, logger: PingStateLogger, results: readonly PingResult[], context: PingStateContext): Promise<void> {
  await Promise.all(
    results
      .filter((result) => !result.skipped)
      .map(async (result) => {
        const source = context.mapping.sources.find((candidate) => candidate.id === result.sourceId);
        if (source === undefined) return;
        try {
          await store.applyPingState({
            sourceId: result.sourceId,
            reachable: result.current === 'reachable',
            reason: result.reason,
            observedAt: new Date(result.startedAt).toISOString(),
            identityHash: identityHashOf(source),
            configHash: source.configHash,
          });
        } catch (error) {
          if (error instanceof RulesRefusal) return;
          logger.warn({ event: 'source.ping_state_failed', sourceId: result.sourceId }, 'source ping state write failed');
        }
      }),
  );
}
