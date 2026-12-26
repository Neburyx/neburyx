import type { LookupDestination, LookupPrepareResponse, LookupSendResponse, ElementRefs } from '@neburyx/contracts';
import { isServerFailure, type ApiFailure } from '../api/client.js';
import type { Made } from '../access/held-access.js';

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
  | { readonly kind: 'changed' }
  /** What was prepared was dropped because the person's access changed, or its source did. */
  | { readonly kind: 'cleared'; readonly why: 'changed' | 'repointed' }
  | { readonly kind: 'not-allowed' };

export type PanelOutcome =
  | { readonly kind: 'answer'; readonly answer: LookupSendResponse }
  | { readonly kind: 'cancelled-unknown' }
  | { readonly kind: 'unconfirmed' }
  /** `byRole` marks the answer this dialog held back itself; without it the server withheld it because access changed. */
  | { readonly kind: 'withheld'; readonly dispatched: LookupSendResponse['dispatched']; readonly byRole?: true }
  | { readonly kind: 'no-answer' }
  /** The result was dropped because the person's access changed, or its source did. */
  | { readonly kind: 'cleared'; readonly why: 'changed' | 'repointed' | 'unresolved' };

export interface PanelState {
  /** The title of what was looked up; left out of a result the person may no longer see. */
  readonly subject?: string;
  readonly destination: { readonly id: string; readonly label: string; readonly host: string };
  readonly confirmedAt: string;
  readonly parameterNames: readonly string[];
  /** Where the focus goes back to when the panel is closed: the control that opened the lookup, if it is still on the page. */
  readonly returnTo?: HTMLElement | null;
  /** The access the lookup was asked for under. */
  readonly made?: Made;
  /** What a result names, and the mask it was asked under, for the check before it is shown again. */
  readonly named?: { readonly refs: ElementRefs; readonly mask: boolean };
  readonly outcome: PanelOutcome;
}

const reasonOf = (failure: ApiFailure): string | undefined => (isServerFailure(failure) ? failure.details?.reason : undefined);

/** The server's own plain sentence, only for the refusals that are about the lookup or the investigation's state: any other failure is told in the generic words. */
const SPOKEN_REASONS: ReadonlySet<string> = new Set(['investigation-read-only', 'source-changed', 'lookup-entity-not-taken', 'lookup-approval-invalid']);

export function prepareFailure(failure: ApiFailure): Step {
  const reason = reasonOf(failure);
  if (reason === 'lookup-running') return { kind: 'running' };
  if (reason === 'lookup-not-allowed') return { kind: 'not-allowed' };
  if (reason === 'lookup-nothing-to-send') return { kind: 'nothing-to-send' };
  const spoken = isServerFailure(failure) && (failure.code === 'SOURCE_UNAVAILABLE' || (reason !== undefined && SPOKEN_REASONS.has(reason)));
  return spoken && isServerFailure(failure) ? { kind: 'prepare-failed', sentence: failure.message } : { kind: 'prepare-failed' };
}

export function sendFailure(failure: ApiFailure, approvalMinutes: number): { readonly step: Step } | { readonly panel: PanelOutcome } {
  if (failure.code === 'ABORTED') return { panel: { kind: 'cancelled-unknown' } };
  if (failure.code === 'AUDIT_UNAVAILABLE' && isServerFailure(failure)) {
    // a request that is not known to have left is not said to have: the wording of an unknown failure
    if (failure.details?.sent !== true) return { step: { kind: 'not-recorded' } };
    return failure.details.dispatched === 'yes' ? { panel: { kind: 'unconfirmed' } } : { panel: { kind: 'no-answer' } };
  }
  const reason = reasonOf(failure);
  if (reason === 'lookup-result-withheld') return { panel: { kind: 'withheld', dispatched: (isServerFailure(failure) ? failure.details?.dispatched : undefined) ?? 'unknown' } };
  if (reason === 'lookup-approval-expired') return { step: { kind: 'expired', minutes: (isServerFailure(failure) ? failure.details?.approvalMinutes : undefined) ?? approvalMinutes } };
  if (reason === 'lookup-approval-used') return { step: { kind: 'used' } };
  if (reason === 'lookup-changed' || reason === 'source-changed' || reason === 'investigation-read-only') return { step: { kind: 'changed' } };
  if (reason === 'lookup-running') return { step: { kind: 'running' } };
  if (reason === 'lookup-not-allowed') return { step: { kind: 'not-allowed' } };
  return { panel: { kind: 'no-answer' } };
}

export interface PayloadRow {
  readonly parameter: string;
  readonly value: string | undefined;
}

/** The parameter names a destination takes for one entity type, in its order; none when it takes nothing for that type. */
export function namesFor(destination: LookupDestination | undefined, entityType: string): readonly string[] {
  return destination?.fieldsByType.find((entry) => entry.entityType === entityType)?.parameterNames ?? [];
}

/** The fields of this entity type in the destination's order. A prepared lookup is the authority on which fields there are: only its own sent and not-sent fields are rows, each with a value only if it is sent, so a row never says why. */
export function rowsOf(names: readonly string[], prepared: LookupPrepareResponse | undefined): readonly PayloadRow[] {
  if (prepared === undefined) return names.map((parameter) => ({ parameter, value: undefined }));
  const sent = new Map(prepared.payload.map((entry) => [entry.parameter, entry.value]));
  const known = new Set([...sent.keys(), ...prepared.notSent.map((entry) => entry.parameter)]);
  const ordered = [...names.filter((name) => known.has(name)), ...[...known].filter((name) => !names.includes(name))];
  return ordered.map((parameter) => ({ parameter, value: sent.get(parameter) }));
}

export function elapsedText(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
