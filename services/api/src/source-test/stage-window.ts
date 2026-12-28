import type { Clock } from '../gate/types.js';

/** For each role with a rule, whether it sees what a read is about. */
export type SeenBy = readonly boolean[];

/**
 * The time of a stage as the roles that see the next read can tell it: a read of something one of them does not see is not counted, so that a slow read
 * of a hidden type changes nothing a role is told about the types it sees.
 */
export function stageTime(clock: Clock) {
  const started = clock();
  const reads: { readonly seenBy: SeenBy; readonly ms: number }[] = [];
  return {
    spentFor(seenBy: SeenBy): number {
      const unseen = reads.filter((read) => seenBy.some((sees, role) => sees && read.seenBy[role] !== true));
      return clock() - started - unseen.reduce((sum, read) => sum + read.ms, 0);
    },
    async timed<T>(seenBy: SeenBy, read: () => Promise<T>): Promise<T> {
      const from = clock();
      const result = await read();
      reads.push({ seenBy, ms: clock() - from });
      return result;
    },
  };
}
