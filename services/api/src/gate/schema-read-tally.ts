import type { SchemaReadCount } from '@neburyx/contracts';

/** The most traces counted at once: far above the agent runs one process holds. */
export const TRACKED_TRACES = 1_024;

/** One count per process, kept outside every gate, so a gate the dev reload replaces counts into the same tally. */
export interface SchemaReadTally {
  /** Counts the schema reads of the trace from now until the count is released; over the bound, a count that cannot say (`undefined`), never a low one. */
  track(traceId: string): SchemaReadCount;
  /** One schema read of the trace settled, whatever its answer: one per event the gate attempted. */
  settled(traceId: string): void;
}

const UNCOUNTED: SchemaReadCount = { count: () => undefined, release: () => undefined };

export function createSchemaReadTally(limit = TRACKED_TRACES): SchemaReadTally {
  const counters = new Map<string, Set<{ value: number }>>();
  return {
    track(traceId) {
      const held = counters.get(traceId);
      if (held === undefined && counters.size >= limit) return UNCOUNTED;
      const counter = { value: 0 };
      const set = held ?? new Set();
      set.add(counter);
      counters.set(traceId, set);
      let released = false;
      return {
        count: () => counter.value,
        release: () => {
          if (released) return;
          released = true;
          set.delete(counter);
          if (set.size === 0 && counters.get(traceId) === set) counters.delete(traceId);
        },
      };
    },
    settled(traceId) {
      for (const counter of counters.get(traceId) ?? []) counter.value += 1;
    },
  };
}
