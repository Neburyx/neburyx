import { RequestCancelled } from '../errors.js';
import type { Clock, IndexSnapshot } from './types.js';

/** How long one read of a source's schema serves the later reads of the same trace. */
export const SCHEMA_READ_REUSE_MS = 60_000;
/** Room for every trace that can hold one of a source's 32 read slots, several times over. */
export const SCHEMA_READ_ENTRIES = 256;

type SchemaAnswer = IndexSnapshot | 'unverified';

interface SchemaReadKey {
  readonly traceId: string;
  readonly sourceId: string;
  readonly policyVersion: string;
  /** The restriction the listing was made under, as `restrictionKeyOf` writes it: a listing is not shared between two. */
  readonly view: string;
}

interface Entry {
  readonly answer: Promise<SchemaAnswer>;
  /** Settles when the events the schema read started are stored; rejects when one could not be. */
  readonly stored: Promise<void>;
  readonly made: number;
}

export interface SchemaReadReuse {
  /**
   * The schema read of the key: one started less than the reuse time ago, or a new one made by `read`. The promise of the read's stored events goes into `events`, so the data read that used it
   * answers only once they are stored, and is refused when one is lost.
   */
  read(key: SchemaReadKey, signal: AbortSignal | undefined, read: (events: Promise<void>[]) => Promise<SchemaAnswer>, events: Promise<void>[]): Promise<SchemaAnswer>;
}

function waitFor<T>(answer: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return answer;
  if (signal.aborted) return Promise.reject(new RequestCancelled());
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new RequestCancelled());
    signal.addEventListener('abort', stop, { once: true });
    answer.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** `reuseMs` 0 makes every read its own, as a canary of the tests that count schema reads. */
export function createSchemaReadReuse(clock: Clock, reuseMs = SCHEMA_READ_REUSE_MS, entries = SCHEMA_READ_ENTRIES): SchemaReadReuse {
  const memo = new Map<string, Entry>();
  const drop = (key: string, entry: Entry): void => {
    if (memo.get(key) === entry) memo.delete(key);
  };
  const insert = (key: string, entry: Entry, now: number): void => {
    memo.delete(key);
    if (memo.size >= entries) for (const [other, held] of memo) if (now - held.made >= reuseMs) memo.delete(other);
    if (memo.size >= entries) {
      const [oldest] = memo.keys();
      if (oldest !== undefined) memo.delete(oldest);
    }
    memo.set(key, entry);
  };
  const make = (key: string, read: (events: Promise<void>[]) => Promise<SchemaAnswer>, now: number): Entry => {
    const own: Promise<void>[] = [];
    const answer = read(own);
    const settled = (): Promise<void> => Promise.all(own).then(() => undefined);
    const stored = answer.then(settled, settled);
    const entry: Entry = { answer, stored, made: now };
    // a failed read and a lost event are never reused: the entry goes before any caller resumes
    answer.catch(() => drop(key, entry));
    stored.catch(() => drop(key, entry));
    insert(key, entry, now);
    return entry;
  };
  return {
    async read(key, signal, read, events) {
      const name = JSON.stringify([key.traceId, key.sourceId, key.policyVersion, key.view]);
      for (;;) {
        const now = clock();
        const found = memo.get(name);
        const live = found !== undefined && now - found.made < reuseMs ? found : undefined;
        const entry = live ?? make(name, read, now);
        try {
          const answer = await (live === undefined ? entry.answer : waitFor(entry.answer, signal));
          events.push(entry.stored);
          return answer;
        } catch (error) {
          // the read another caller started was stopped by that caller's signal, not this one's: this caller reads for itself
          if (live !== undefined && error instanceof RequestCancelled && signal?.aborted !== true) continue;
          events.push(entry.stored);
          throw error;
        }
      }
    },
  };
}
