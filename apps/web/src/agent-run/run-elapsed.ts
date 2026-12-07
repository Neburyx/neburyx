/** Where the shown elapsed time stands: a value and the local time it was taken at; `held` while a poll answered lower than the display, so the display does not move until the server catches up. */
export interface ElapsedAnchor {
  readonly ms: number;
  readonly atMs: number;
  readonly held: boolean;
}

/** The elapsed time to show at `nowMs`: it advances by the local clock only while the run is running and not held, and never past the time limit. */
export function shownElapsedMs(anchor: ElapsedAnchor, nowMs: number, advancing: boolean, limitMs: number): number {
  if (!advancing || anchor.held) return anchor.ms;
  return Math.min(anchor.ms + Math.max(0, nowMs - anchor.atMs), Math.max(limitMs, anchor.ms));
}

/** The anchor after a poll: the server's value is taken unless it is lower than what is shown, in which case the display holds until the server's value reaches it. */
export function anchorAfterPoll(previous: ElapsedAnchor | undefined, serverMs: number, nowMs: number, advancing: boolean, limitMs: number): ElapsedAnchor {
  if (previous === undefined) return { ms: serverMs, atMs: nowMs, held: false };
  const shown = shownElapsedMs(previous, nowMs, advancing, limitMs);
  return serverMs >= shown ? { ms: serverMs, atMs: nowMs, held: false } : { ms: shown, atMs: nowMs, held: true };
}

/** A duration as minutes and seconds, as the frames write it ("0:42", "5:00"). */
export function durationText(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
