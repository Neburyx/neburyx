import { AsyncLocalStorage } from 'node:async_hooks';
import type { SourceLimitsStore } from '@neburyx/contracts';
import { readSavedLimits, type SavedRead } from './limits.js';

/** For each source, what the work was first told of its saved limits. */
const kept = new AsyncLocalStorage<Map<string, Promise<SavedRead>>>();

/** Runs work whose reads are all held to one answer of each source's saved limits, so that a save never changes it on the way. Work already inside keeps the answer it has. */
export function keepingLimits<T>(work: () => T): T {
  return kept.getStore() === undefined ? kept.run(new Map(), work) : work();
}

/** Runs work that reads the saved limits for itself, whatever the work around it was told: a step of work that outlives the request which started it. */
export function keepingNewLimits<T>(work: () => T): T {
  return kept.run(new Map(), work);
}

export interface SavedLimitsReader {
  /** The saved limits of a source: the answer the work already has, or else a read of them, which the work then keeps. */
  of(sourceId: string, traceId: string): Promise<SavedRead>;
  /** The answer the work already has, and none where it has not asked: what a read of the system itself is held to. */
  held(sourceId: string): Promise<SavedRead> | undefined;
}

export function createSavedLimitsReader(member: (() => SourceLimitsStore | undefined) | undefined, onFailure: (traceId: string) => void): SavedLimitsReader {
  return {
    of: (sourceId, traceId) => {
      const answers = kept.getStore();
      const held = answers?.get(sourceId);
      if (held !== undefined) return held;
      const answer = readSavedLimits(member, [sourceId], () => onFailure(traceId));
      answers?.set(sourceId, answer);
      return answer;
    },
    held: (sourceId) => kept.getStore()?.get(sourceId),
  };
}
