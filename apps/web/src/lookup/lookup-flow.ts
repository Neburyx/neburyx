import type { LookupPrepareResponse, LookupSendResponse } from '@neburyx/contracts';
import { isServerFailure, type ApiFailure } from '../api/client.js';

/** Where the dialog stands: each is a state of the frames. */
export type Step =
  | { readonly kind: 'preparing' }
  | { readonly kind: 'ready'; readonly prepared: LookupPrepareResponse }
  | { readonly kind: 'prepare-failed'; readonly sentence?: string }
  | { readonly kind: 'nothing-to-send' }
  | { readonly kind: 'running' }
  | { readonly kind: 'sending'; readonly prepared: LookupPrepareResponse; readonly startedAt: number }
  | { readonly kind: 'not-recorded' }
  | { readonly kind: 'expired'; readonly minutes: number }
  | { readonly kind: 'used' }
  | { readonly kind: 'changed' };

/** What closes the dialog and opens the panel: an answer, or why there is none. */
export type PanelOutcome =
  | { readonly kind: 'answer'; readonly answer: LookupSendResponse }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'unconfirmed' }
  | { readonly kind: 'no-answer' };

export interface PanelState {
  readonly subject: string;
  readonly destination: { readonly id: string; readonly label: string; readonly host: string };
  /** The moment the person confirmed. */
  readonly confirmedAt: string;
  readonly parameterNames: readonly string[];
  readonly outcome: PanelOutcome;
}

const reasonOf = (failure: ApiFailure): string | undefined => (isServerFailure(failure) ? failure.details?.reason : undefined);

/** The server's own plain sentence, only for the refusals that are about the lookup or the investigation's state: any other failure is told in the generic words. */
const SPOKEN_REASONS: ReadonlySet<string> = new Set(['investigation-read-only', 'source-changed', 'lookup-entity-not-taken', 'lookup-approval-invalid']);

export function prepareFailure(failure: ApiFailure): Step {
  const reason = reasonOf(failure);
  if (reason === 'lookup-running') return { kind: 'running' };
  if (reason === 'lookup-nothing-to-send') return { kind: 'nothing-to-send' };
  const spoken = isServerFailure(failure) && reason !== undefined && SPOKEN_REASONS.has(reason);
  return spoken && isServerFailure(failure) ? { kind: 'prepare-failed', sentence: failure.message } : { kind: 'prepare-failed' };
}

/** What a failed confirmation leaves: a state of the dialog, or the panel of a request that had left. */
export function sendFailure(failure: ApiFailure, approvalMinutes: number): { readonly step: Step } | { readonly panel: PanelOutcome } {
  if (failure.code === 'ABORTED') return { panel: { kind: 'cancelled' } };
  if (failure.code === 'AUDIT_UNAVAILABLE' && isServerFailure(failure)) return failure.details?.sent === true ? { panel: { kind: 'unconfirmed' } } : { step: { kind: 'not-recorded' } };
  const reason = reasonOf(failure);
  if (reason === 'lookup-approval-expired') return { step: { kind: 'expired', minutes: (isServerFailure(failure) ? failure.details?.approvalMinutes : undefined) ?? approvalMinutes } };
  if (reason === 'lookup-approval-used') return { step: { kind: 'used' } };
  if (reason === 'lookup-changed') return { step: { kind: 'changed' } };
  if (reason === 'lookup-running') return { step: { kind: 'running' } };
  return { panel: { kind: 'no-answer' } };
}

export interface PayloadRow {
  readonly parameter: string;
  /** Absent for a field that is not sent. */
  readonly value: string | undefined;
}

/** The fields in the order the destination takes them: a value for each field that is sent, and none for any other, so a row never says why. */
export function rowsOf(parameterNames: readonly string[], prepared: LookupPrepareResponse | undefined): readonly PayloadRow[] {
  const sent = new Map(prepared?.payload.map((entry) => [entry.parameter, entry.value]) ?? []);
  const extra = [...sent.keys(), ...(prepared?.notSent.map((entry) => entry.parameter) ?? [])].filter((name) => !parameterNames.includes(name));
  return [...parameterNames, ...new Set(extra)].map((parameter) => ({ parameter, value: sent.get(parameter) }));
}

/** m:ss for the seconds of a wait. */
export function elapsedText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
