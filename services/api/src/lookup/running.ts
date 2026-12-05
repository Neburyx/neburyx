/** The outside lookups in flight in this process, one per person: a second is refused while one runs. */
export interface LookupRunning {
  /** True while a lookup of the person is in flight. */
  isRunning(userId: string): boolean;
  /** Marks the person's lookup as running and returns the call that ends it, or undefined when one is already running. */
  begin(userId: string): (() => void) | undefined;
}

export function createLookupRunning(): LookupRunning {
  const running = new Set<string>();
  return {
    isRunning: (userId) => running.has(userId),
    begin(userId) {
      if (running.has(userId)) return undefined;
      running.add(userId);
      return () => {
        running.delete(userId);
      };
    },
  };
}
