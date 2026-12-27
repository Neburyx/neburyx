import type { LookupDestinationsResponse, LookupPrepareRequest, LookupPrepareResponse, LookupSendResponse } from '@neburyx/contracts';
import type { ApiClient, ApiFailure, ApiResult } from '../api/client.js';
import type { LookupResult, PanelState } from '../lookup/lookup-flow.js';
import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { contentOf, droppedOf, dropContent, hold, judge, madeBy, madeOf, namedOf, standingOf, useIn, type Held, type NamedRefs, type Withheld } from './gate.js';
import { heldAccessOf, isOutOfDate, UNREAD } from './held-access.js';
import type { Made, OutOfDate } from './held-made.js';
import { useDisplay, type Display } from './use-display.js';

/** Why something that just arrived may not be kept: it names other access than the record, read once more, gives. */
async function outOfDate(state: ClientState | undefined, client: ApiClient, ...made: readonly Made[]): Promise<OutOfDate | undefined> {
  if (state === undefined) return undefined;
  for (const one of made) {
    const standing = standingOf(state, one);
    if (standing === undefined || !isOutOfDate(standing)) continue;
    const { withheld } = await judge(state, client, one, undefined);
    if (withheld !== undefined && isOutOfDate(withheld)) return withheld;
  }
  return undefined;
}

export interface LookupList {
  readonly value: LookupDestinationsResponse;
  readonly made: Made;
}

/** The destinations a person is offered are cut to what they may read, so a list made under other access than the record's is not kept. */
export async function readDestinations(state: ClientState | undefined, client: ApiClient, sourceId: string): Promise<ApiResult<LookupList>> {
  const answer = await client.lookupDestinations(sourceId);
  if (!answer.ok) return answer;
  const made = madeBy(sourceId, answer.value);
  if (state !== undefined && standingOf(state, made) !== undefined && (await judge(state, client, made, undefined)).withheld !== undefined) return { ok: false, failure: { code: 'UNEXPECTED_FAILURE' } };
  return { ok: true, value: { value: answer.value, made } };
}

/** Whether the list may be offered as the record is now. */
export const isListed = (state: ClientState | undefined, list: LookupList): boolean => state === undefined || standingOf(state, list.made) === undefined;

export function useIsListed(state: ClientState | undefined, list: LookupList | undefined): boolean {
  return useStoreSelector(state === undefined ? UNREAD : heldAccessOf(state).record, () => list === undefined || isListed(state, list));
}

export type Prepared =
  | { readonly ok: true; readonly held: Held<LookupPrepareResponse>; readonly approvalToken: string }
  | { readonly ok: false; readonly approvalToken?: string; readonly failure: ApiFailure }
  | { readonly ok: false; readonly approvalToken: string; readonly cleared: OutOfDate };

export async function prepareLookup(state: ClientState | undefined, client: ApiClient, request: LookupPrepareRequest, named: NamedRefs, sourceId: string): Promise<Prepared> {
  const done = await client.lookupPrepare(request);
  if (!done.ok) return done;
  const { approvalToken } = done.value;
  const made = madeBy(sourceId, done.value);
  const cleared = await outOfDate(state, client, made);
  if (cleared !== undefined) return { ok: false, approvalToken, cleared };
  return { ok: true, approvalToken, held: hold(made, done.value, { named, fresh: true }) };
}

export const usePrepared = (state: ClientState | undefined, client: ApiClient, held: Held<LookupPrepareResponse> | undefined): Display<LookupPrepareResponse> => useDisplay(state, held, { client });

/** What a send may still say of the preparation it confirmed: nothing of it once it was dropped. */
export const preparedOf = (held: Held<LookupPrepareResponse>): LookupPrepareResponse | undefined => contentOf(held);

export interface Sending {
  readonly mask: boolean;
  readonly sourceId: string;
  readonly signal: AbortSignal;
  /** Runs as the request leaves; it says no where the person gave up while the access was read. */
  readonly leaving: (prepared: LookupPrepareResponse) => boolean;
}

export type Sent =
  | { readonly done: false; readonly withheld: Withheld }
  | { readonly done: true; readonly value: undefined }
  | { readonly done: true; readonly value: Promise<ApiResult<LookupSendResponse>> };

export function sendLookup(state: ClientState | undefined, client: ApiClient, held: Held<LookupPrepareResponse>, { mask, sourceId, signal, leaving }: Sending): Promise<Sent> {
  const send = (prepared: LookupPrepareResponse) => (leaving(prepared) ? client.lookupSend(prepared.approvalToken, mask, signal, sourceId) : undefined);
  if (state === undefined) {
    const prepared = contentOf(held);
    return Promise.resolve(prepared === undefined ? { done: false, withheld: droppedOf(held) ?? 'unresolved' } : { done: true, value: send(prepared) });
  }
  return useIn(state, client, held, send) as Promise<Sent>;
}

/**
 * What became of a lookup, bound to the preparation and to the answer: where either was made under other access than the record's, nothing of it is kept.
 */
export async function holdResult(
  state: ClientState | undefined,
  client: ApiClient,
  prepared: Held<LookupPrepareResponse>,
  result: LookupResult,
  answer: LookupSendResponse | undefined,
  shown: boolean,
): Promise<Held<LookupResult>> {
  const asked = madeOf(prepared);
  const answered = answer === undefined ? asked : madeBy(asked.sourceId, answer);
  const held = hold(answered, result, { named: namedOf(prepared), fresh: shown });
  const cleared = droppedOf(prepared) ?? (await outOfDate(state, client, asked, answered));
  if (cleared !== undefined) dropContent(held, cleared);
  return held;
}

export const useResult = (state: ClientState | undefined, held: Held<LookupResult> | undefined): Display<LookupResult> => useDisplay(state, held);

/** Takes the title read with values the person may no longer be shown, and says nothing else of the result. */
export function withoutSubject(panel: PanelState): PanelState {
  const result = contentOf(panel.held);
  if (result?.subject === undefined) return panel;
  const { subject: _subject, ...rest } = result;
  return { ...panel, held: hold(madeOf(panel.held), rest, { named: namedOf(panel.held) }) };
}

export const clearedOf = (held: Held<unknown>): OutOfDate | undefined => droppedOf(held);
