/**
 * The reviewed classification of the two bookkeeping routes of the thread: the exact fields each may return while the audit store is down. Neither carries a stored text, a title or a source value, and neither writes a delivery event.
 * The lookup answers ids the caller may already open, and the clear answers whether the caller's own thread was deleted; the clear keeps its queued event and never waits for the audit store, so a person can always delete their own stored content.
 */
export const THREAD_LOOKUP_FIELDS = ['withChat'] as const;
export const THREAD_CLEAR_FIELDS = ['cleared'] as const;
