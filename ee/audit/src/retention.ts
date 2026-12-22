import { setTimeout as pause } from 'node:timers/promises';
import type { AuditMonth, MonthSeal, RetentionStore, SealReference, SignatureState } from './retention-store.js';
import type { AuditVerification, FindingCode } from './verify-findings.js';
import { DEFAULT_WINDOW_MICROS } from './windows-due.js';

/** How many times a month is asked for while its locks stay busy, and the pause between. */
export const DROP_ATTEMPTS = 5;
export const DROP_PAUSE_MS = 200;
const LOCK_NOT_AVAILABLE = '55P03';
const NOT_ACCOUNTED_FOR = 'AU003';

export type KeptReason = FindingCode | 'not-sealed' | 'events-not-checked' | 'no-signed-seal' | 'check-failed' | 'busy' | 'refused' | 'not-a-month';

interface RemovedMonth {
  readonly month: string;
  readonly events: number;
}

interface KeptMonth {
  readonly month: string;
  readonly reason: KeptReason;
}

export interface RetentionRun {
  readonly dropped: readonly RemovedMonth[];
  readonly kept: readonly KeptMonth[];
}

interface MonthToRemove {
  readonly month: string;
  readonly reference: SealReference;
  readonly signatures: SignatureState;
}

export interface RetentionOptions {
  readonly retentionDays: number;
  /** The public keys that may have signed the seals, none where no signing key is configured, and the signing date. */
  readonly publicKeys: readonly string[];
  readonly signedFromMicros?: bigint;
  /** Checks the seals and events of one range, against the keys and the signing date when there are keys. */
  readonly verify: (check: { readonly fromMicros: bigint; readonly toMicros: bigint; readonly publicKeys?: readonly string[]; readonly signedFromMicros?: bigint }) => Promise<AuditVerification>;
  readonly newId: () => string;
  /** Runs before a month is asked to be removed, so the log holds its last seal before the month is gone. */
  readonly onRemoving: (month: MonthToRemove) => void;
  readonly sleep?: (ms: number) => Promise<void>;
}

function sqlStateOf(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  return typeof code === 'string' && code.length === 5 ? code : undefined;
}

function isUtcMonth({ month, lowerMicros, upperMicros }: AuditMonth): boolean {
  const start = Date.parse(`${month}-01T00:00:00Z`);
  const following = new Date(start);
  following.setUTCMonth(following.getUTCMonth() + 1);
  return lowerMicros === BigInt(start) * 1000n && upperMicros === BigInt(following.getTime()) * 1000n;
}

/**
 * Whether the seals are the month's whole cover: each a 5-minute window on a 5-minute boundary inside the month, numbered and timed one after the other, from the month's start (or the chain's) to its end.
 * The function that removes a month applies the same rule under its own lock.
 */
export function coversMonth(month: AuditMonth, seals: readonly MonthSeal[]): boolean {
  let previous: MonthSeal | undefined;
  for (const seal of seals) {
    const { startMicros, endMicros } = seal;
    if (startMicros === null || endMicros === null) return false;
    if (startMicros < month.lowerMicros || endMicros > month.upperMicros) return false;
    if (endMicros - startMicros !== DEFAULT_WINDOW_MICROS || startMicros % DEFAULT_WINDOW_MICROS !== 0n) return false;
    if (previous === undefined) {
      if (startMicros !== month.lowerMicros && seal.seq !== 1n) return false;
    } else if (startMicros !== previous.endMicros || seal.seq !== previous.seq + 1n) {
      return false;
    }
    previous = seal;
  }
  return previous?.endMicros === month.upperMicros;
}

/** The seal the removal of a month is tied to, and what can be said of the month's signatures. */
interface Verified {
  readonly reference: SealReference;
  readonly signatures: SignatureState;
}

/** The check of one range with what the settings say about signatures. */
function checkOf(options: RetentionOptions, fromMicros: bigint, toMicros: bigint): Promise<AuditVerification> {
  if (options.publicKeys.length === 0) return options.verify({ fromMicros, toMicros });
  return options.verify({ fromMicros, toMicros, publicKeys: options.publicKeys, ...(options.signedFromMicros === undefined ? {} : { signedFromMicros: options.signedFromMicros }) });
}

/** What the signatures of a range that passed come to, or why it does not pass: a seal let off its signature with no later signed seal to hold it. */
function signaturesOf(options: RetentionOptions, verification: Extract<AuditVerification, { outcome: 'ok' }>): SignatureState | 'no-signed-seal' {
  if (options.publicKeys.length === 0) return 'not-checked-no-key';
  const { signing } = verification;
  if (signing === undefined || signing.excused === 0) return 'checked';
  return signing.vouched ? 'not-checked-signing-date' : 'no-signed-seal';
}

/** A month with no seal holds nothing to verify and is removed only before the chain begins; its first seal, which the removal is tied to, is then verified in its place. */
async function beforeChain(store: RetentionStore, options: RetentionOptions, month: AuditMonth): Promise<Verified | KeptReason> {
  const first = await store.firstSeal();
  if (first === undefined || first.startMicros === null || first.endMicros === null || first.startMicros < month.upperMicros) return 'not-sealed';
  const verification = await checkOf(options, first.startMicros, first.endMicros);
  if (verification.outcome !== 'ok') return verification.outcome === 'findings' ? (verification.findings[0]?.code ?? 'check-failed') : 'not-sealed';
  const signatures = signaturesOf(options, verification);
  return signatures === 'no-signed-seal' ? signatures : { reference: { seq: verification.lastSeq, sealHash: verification.lastSealHash, endMicros: first.endMicros }, signatures };
}

async function verifiedOf(store: RetentionStore, options: RetentionOptions, month: AuditMonth): Promise<Verified | KeptReason> {
  const verification = await checkOf(options, month.lowerMicros, month.upperMicros);
  switch (verification.outcome) {
    case 'findings':
      return verification.findings[0]?.code ?? 'check-failed';
    case 'nothing-to-check':
      return beforeChain(store, options, month);
    case 'ok': {
      if (verification.eventsNotChecked.seals > 0) return 'events-not-checked';
      const signatures = signaturesOf(options, verification);
      if (signatures === 'no-signed-seal') return signatures;
      const seals = await store.sealsOfMonth(month);
      const last = seals.at(-1);
      const verified = seals.length === verification.sealsChecked && seals[0]?.seq === verification.firstSeq && last?.seq === verification.lastSeq;
      // the hash is the one the verification read, so a seal replaced since then is refused by the database
      return verified && coversMonth(month, seals) ? { reference: { seq: verification.lastSeq, sealHash: verification.lastSealHash, endMicros: month.upperMicros }, signatures } : 'not-sealed';
    }
  }
}

async function removeMonth(store: RetentionStore, options: RetentionOptions, month: AuditMonth): Promise<RemovedMonth | KeptMonth | undefined> {
  const kept = (reason: KeptReason): KeptMonth => ({ month: month.month, reason });
  if (!isUtcMonth(month)) return kept('not-a-month');
  const verified = await verifiedOf(store, options, month);
  if (typeof verified === 'string') return kept(verified);
  const { reference, signatures } = verified;
  options.onRemoving({ month: month.month, reference, signatures });
  const sleep = options.sleep ?? ((ms: number) => pause(ms));
  for (let attempt = 1; ; attempt += 1) {
    try {
      const events = await store.drop({ month, retentionDays: options.retentionDays, reference, signatures, eventId: options.newId(), traceId: 'retention' });
      return events === undefined ? undefined : { month: month.month, events };
    } catch (error) {
      const state = sqlStateOf(error);
      if (state === undefined) return kept('check-failed');
      if (state !== LOCK_NOT_AVAILABLE) return kept(state === NOT_ACCOUNTED_FOR ? 'not-sealed' : 'refused');
      if (attempt === DROP_ATTEMPTS) return kept('busy');
    }
    await sleep(DROP_PAUSE_MS);
  }
}

/** Removes every month past the retention whose seals verify, oldest first; a month that does not is kept, and the others go on. */
export async function removeExpiredMonths(store: RetentionStore, options: RetentionOptions): Promise<RetentionRun> {
  const dropped: RemovedMonth[] = [];
  const kept: KeptMonth[] = [];
  for (const month of await store.expiredMonths(options.retentionDays)) {
    let outcome: RemovedMonth | KeptMonth | undefined;
    try {
      outcome = await removeMonth(store, options, month);
    } catch {
      outcome = { month: month.month, reason: 'check-failed' };
    }
    if (outcome === undefined) continue;
    if ('reason' in outcome) kept.push(outcome);
    else dropped.push(outcome);
  }
  if (kept.length === 0) return { dropped, kept };
  // another run, or a removal whose answer was lost, may have taken a month that was counted as kept
  const left = new Set((await store.expiredMonths(options.retentionDays)).map(({ month }) => month));
  return { dropped, kept: kept.filter(({ month }) => left.has(month)) };
}
