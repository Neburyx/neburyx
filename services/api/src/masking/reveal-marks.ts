/** The marks of the reveals already on record are held for this long at most, and this many at most. */
export const REVEAL_MARKS_LIMIT = 10_000;
export const REVEAL_MARKS_LIFETIME_MS = 12 * 60 * 60 * 1000;

export interface RevealMarks {
  /**
   * Runs `store` for the first request under this key, and has every other request under it wait for that one write.
   * A write that failed is forgotten, and refuses the requests that waited for it. Without a key, each request writes its own.
   */
  once(key: string | undefined, store: () => Promise<void>): Promise<void>;
}

export function createRevealMarks({ clock = Date.now, limit = REVEAL_MARKS_LIMIT, lifetimeMs = REVEAL_MARKS_LIFETIME_MS }: { readonly clock?: () => number; readonly limit?: number; readonly lifetimeMs?: number } = {}): RevealMarks {
  // in the order they were made, so the first is the oldest
  const marks = new Map<string, { readonly stored: Promise<void>; readonly madeAt: number }>();
  return {
    once(key, store) {
      if (key === undefined) return store();
      const held = marks.get(key);
      if (held !== undefined && clock() - held.madeAt < lifetimeMs) return held.stored;
      marks.delete(key);
      const oldest = marks.size >= limit ? marks.keys().next() : undefined;
      if (oldest?.done === false) marks.delete(oldest.value);
      const stored = store();
      const mark = { stored, madeAt: clock() };
      marks.set(key, mark);
      stored.catch(() => {
        if (marks.get(key) === mark) marks.delete(key);
      });
      return stored;
    },
  };
}
