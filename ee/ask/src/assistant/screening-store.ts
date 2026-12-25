import { randomUUID } from 'node:crypto';
import type { ScreeningVariant } from '@neburyx/contracts';
import type { ScreeningRun } from './screen-list.js';

/** How long a finished screening is kept: long enough to read it in the panel, short enough that it is not a record. */
const SCREENING_TTL_MS = 60 * 60 * 1000;
/** The most screenings held at once; the oldest goes first. */
/** Runs held in all, by every user together (one user's runs can push out another's oldest). Each holds up to 100 elements and, for each element, up to the matchCap of matches, so the bound is on runs, not on memory in matches. */
const SCREENING_MAX_HELD = 500;

/** Who a screening is for and where: the actor who ran it, the investigation and source it ran in, and whether their mask was on. Nothing else about the person. */
export interface ScreeningBinding {
  readonly userId: string;
  readonly investigationId: string;
  readonly sourceId: string;
  readonly mask: boolean;
  /** The policy version of the person's decision on the source when the screening ran; absent when it could not be asked. */
  readonly policyVersion?: string;
}

/** A held screening with the access it was made under, which whoever serves it compares with the person's now. */
export interface FoundScreening extends Pick<ScreeningBinding, 'mask' | 'policyVersion'> {
  readonly run: ScreeningRun;
}

export interface ScreeningStore {
  /** Keeps a finished screening for its owner and returns its opaque ID. A `pending` screening cannot be found until it is released: it is kept back while the audit event of its step is being stored. */
  put(binding: ScreeningBinding, run: ScreeningRun, options?: { readonly pending?: boolean }): string;
  /** Makes a pending screening findable, once its step was recorded. */
  release(id: string): void;
  /** Forgets a screening, when its step could not be recorded: no result is kept that was not audited. */
  drop(id: string): void;
  /** The screening, only for the person, investigation and source it is bound to and only before it expires; an ID that is not theirs, is another investigation's, has expired or never existed is the same `undefined`. */
  find(id: string, asked: Omit<ScreeningBinding, 'mask' | 'policyVersion'>): FoundScreening | undefined;
  /** The variant of the fixed line of a held, released screening (a pending, dropped or expired one has none), for the turn that ran it to say; never given to a client by ID alone. */
  variantOf(id: string): ScreeningVariant | undefined;
}

/** `nothing-compared` when no comparison ran at all and no element was screened, in whole or in part: a run that spent comparisons and then stopped is not that. */
const variantOfRun = (run: ScreeningRun): ScreeningVariant | undefined =>
  run.coverage.comparisons.spent === 0 && !run.elements.some((element) => element.state === 'screened' || element.state === 'partly-screened') ? 'nothing-compared' : undefined;

interface Held {
  readonly binding: ScreeningBinding;
  readonly run: ScreeningRun;
  readonly expiresAtMs: number;
  released: boolean;
}

/**
 * The application's own short-lived store of finished screenings: in memory, never written to a file or a database, so a restart ends every one of them. A run holds element keys, reasons and matches by list entry ID and no
 * value of a list entry or of an element.
 */
export function createScreeningStore(options: { readonly ttlMs?: number; readonly maxHeld?: number; readonly now?: () => number } = {}): ScreeningStore {
  const ttl = options.ttlMs ?? SCREENING_TTL_MS;
  const maxHeld = options.maxHeld ?? SCREENING_MAX_HELD;
  const now = options.now ?? Date.now;
  const held = new Map<string, Held>();
  const prune = (at: number): void => {
    for (const [id, entry] of held) if (entry.expiresAtMs <= at) held.delete(id);
  };
  return {
    put(binding, run, putOptions = {}) {
      const at = now();
      prune(at);
      while (held.size >= maxHeld) {
        const oldest = held.keys().next();
        if (oldest.done === true) break;
        held.delete(oldest.value);
      }
      const id = randomUUID();
      held.set(id, { binding, run, expiresAtMs: at + ttl, released: putOptions.pending !== true });
      return id;
    },
    release(id) {
      const entry = held.get(id);
      if (entry !== undefined) entry.released = true;
    },
    drop(id) {
      held.delete(id);
    },
    variantOf(id) {
      const entry = held.get(id);
      return entry === undefined || !entry.released || entry.expiresAtMs <= now() ? undefined : variantOfRun(entry.run);
    },
    find(id, asked) {
      const entry = held.get(id);
      if (entry === undefined || !entry.released) return undefined;
      if (entry.expiresAtMs <= now()) {
        held.delete(id);
        return undefined;
      }
      const { binding } = entry;
      if (binding.userId !== asked.userId || binding.investigationId !== asked.investigationId || binding.sourceId !== asked.sourceId) return undefined;
      return { run: entry.run, mask: binding.mask, ...(binding.policyVersion === undefined ? {} : { policyVersion: binding.policyVersion }) };
    },
  };
}
