import type { AdminLimit, AdminLimitKey, AdminLimitsResponse } from '@neburyx/contracts';

/** What a person typed over the values in force of one source and has not seen stored. */
export interface LimitDraft {
  /** The saved version the person was looking at when they first changed a value. */
  readonly version: number;
  readonly texts: Partial<Record<AdminLimitKey, string>>;
  /** The version a save of this draft made: the draft is over once that version has been read. */
  readonly savedAs?: number;
  /** A save was refused because another version had been stored since. */
  readonly conflict?: boolean;
  /** What was on the page when the person asked for the newest: the draft moves onto the first answer read after it. */
  readonly moveAfter?: object;
}

export const IN_SECONDS: ReadonlySet<AdminLimitKey> = new Set(['timeoutMs', 'queueWaitMs']);

export const textOf = (key: AdminLimitKey, value: number): string => String(IN_SECONDS.has(key) ? value / 1000 : value);

/** The stored number a text stands for, and none where it is not one: whole numbers, or seconds to the millisecond. */
export function valueOf(key: AdminLimitKey, text: string): number | undefined {
  const given = text.trim();
  if (!(IN_SECONDS.has(key) ? /^\d+(\.\d{1,3})?$/ : /^\d+$/).test(given)) return undefined;
  const value = Math.round(Number(given) * (IN_SECONDS.has(key) ? 1000 : 1));
  return value >= 1 ? value : undefined;
}

const ceilingOf = ({ productCeiling, mappingCeiling }: AdminLimit): number => Math.min(productCeiling ?? 2147483647, mappingCeiling ?? 2147483647);

export interface ReadDraft {
  /** The limits whose typed value differs from the one in force: what a save sends. */
  readonly changed: Partial<Record<AdminLimitKey, number>>;
  /** What keeps a save from being sent, named by the limit it stands at. */
  readonly errors: Partial<Record<AdminLimitKey, string>>;
  /** The limits the person has typed something else into. */
  readonly edited: ReadonlySet<AdminLimitKey>;
}

export function readDraft(limits: readonly AdminLimit[], texts: LimitDraft['texts']): ReadDraft {
  const changed: Partial<Record<AdminLimitKey, number>> = {};
  const errors: Partial<Record<AdminLimitKey, string>> = {};
  const edited = new Set<AdminLimitKey>();
  const inForce = new Map<AdminLimitKey, number>();
  for (const limit of limits) {
    const { key } = limit;
    const text = texts[key];
    const value = text === undefined ? limit.value : valueOf(key, text);
    inForce.set(key, value ?? limit.value);
    if (value === limit.value) continue;
    edited.add(key);
    const most = ceilingOf(limit);
    if (value === undefined || value > most) errors[key] = IN_SECONDS.has(key) ? `Enter seconds from 0.001 to ${textOf(key, most)}.` : `Enter a whole number from 1 to ${most.toLocaleString('en-US')}.`;
    else changed[key] = value;
  }
  const source = inForce.get('sourceConcurrency');
  if (errors.userConcurrency === undefined && source !== undefined && (inForce.get('userConcurrency') ?? 0) > source) errors.userConcurrency = `Per user cannot be more than per source (${source}).`;
  return { changed, errors, edited };
}

/** What is still typed once a newer answer has been read: it stands on that version, and a value the answer holds already is no change. */
export function movedOnto({ version, limits }: AdminLimitsResponse, { texts }: LimitDraft): LimitDraft {
  const { edited } = readDraft(limits, texts);
  return { version, texts: Object.fromEntries(Object.entries(texts).filter(([key]) => edited.has(key as AdminLimitKey))) };
}
