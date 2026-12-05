/** The outside lookups in flight in this process, one per person: a second is refused while one runs. */
export interface LookupRunning {
  isRunning(userId: string): boolean;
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
