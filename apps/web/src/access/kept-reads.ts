import type { AgentRunContinuationResponse, AgentRunResultResponse, AgentRunStatusResponse } from '@neburyx/contracts';
import { leadStepCompleted } from '../agent-run/run-steps.js';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { dropContent, hold, judge, madeBy, type Held } from './gate.js';
import { heldAccessOf, markUntagged } from './held-record.js';
import { keepReply } from './kept.js';
import { recordedRefs, type RecordedRefs } from './refs-held.js';

/** The reads of what the server keeps about a source: each answer comes back held, so it is drawn only through the gate. */

type Read<T> = { readonly ok: true; readonly value: T };

const kept = <T extends object, F extends { readonly ok: false }>(sourceId: string | null, result: Read<T> | F): Read<Held<T>> | F => (result.ok ? { ok: true, value: keepReply(sourceId, result.value) } : result);

export const readKeptNotes = async (client: ApiClient, sourceId: string | null, investigationId: string, mask: boolean, signal: AbortSignal) => kept(sourceId, await client.readAiNotes(investigationId, mask, signal));

export const readKeptScreening = async (client: ApiClient, sourceId: string | null, investigationId: string, screeningId: string, mask: boolean, signal: AbortSignal) =>
  kept(sourceId, await client.readScreening(investigationId, screeningId, mask, signal));

export const readKeptCheckedList = async (client: Pick<ApiClient, 'getAgentRunCheckedList'>, sourceId: string | null, investigationId: string, runId: string, signal: AbortSignal) =>
  kept(sourceId, await client.getAgentRunCheckedList(investigationId, runId, signal));

export const readKeptSavedList = async (client: Pick<ApiClient, 'getSavedCheckedList'>, sourceId: string | null, investigationId: string, mask: boolean, signal: AbortSignal) =>
  kept(sourceId, await client.getSavedCheckedList(investigationId, mask, signal));

/** Which run the saved list of an investigation is of and when it was saved: nothing of what it holds. */
export async function readSavedListHead(client: Pick<ApiClient, 'getSavedCheckedList'>, investigationId: string, mask: boolean, signal: AbortSignal) {
  const result = await client.getSavedCheckedList(investigationId, mask, signal);
  return result.ok ? { ok: true as const, runId: result.value.list.runId, savedAt: result.value.savedAt } : result;
}

/** What a poll of a run is steered by, beside its held answer: nothing of it is drawn. */
export interface RunStatus {
  readonly state: AgentRunStatusResponse['state'];
  readonly elapsedMs: number | undefined;
  readonly timeLimitMs: number;
  readonly runId: string;
  readonly leadStepDone: boolean;
  readonly held: Held<AgentRunStatusResponse>;
}

export async function readKeptRunStatus(client: ApiClient, sourceId: string | null, investigationId: string, runId: string) {
  const result = await client.getAgentRunStatus(investigationId, runId);
  if (!result.ok) return result;
  const status = result.value;
  const value: RunStatus = { state: status.state, elapsedMs: status.elapsedMs, timeLimitMs: status.usage.timeMs.limit, runId: status.runId, leadStepDone: leadStepCompleted(status), held: keepReply(sourceId, status) };
  return { ok: true as const, value };
}

/** The wait a run is on: what a decision is sent by, beside the held description. */
export interface RunWait {
  readonly waitId: string;
  readonly decided: boolean;
  readonly held: Held<AgentRunContinuationResponse>;
}

export async function readKeptRunWait(client: ApiClient, sourceId: string | null, investigationId: string, runId: string) {
  const result = await client.getAgentRunContinuation(investigationId, runId);
  if (!result.ok) return result;
  const value: RunWait = { waitId: result.value.waitId, decided: result.value.decided, held: keepReply(sourceId, result.value) };
  return { ok: true as const, value };
}

export interface ShownLeads {
  readonly shown: number;
  readonly moreNotShown: boolean;
}

/** How many leads the result of a run shows: nothing of the leads themselves. */
export async function readKeptLeadCount(client: ApiClient, sourceId: string | null, investigationId: string, runId: string) {
  const result = await client.getAgentRunResult(investigationId, runId);
  if (!result.ok) return result;
  const value: ShownLeads = { shown: result.value.leads.length, moreNotShown: result.value.leadsNotShown !== undefined };
  return { ok: true as const, value: hold(markUntagged(madeBy(sourceId, result.value)), value) };
}

/** The result of a run with what `displayOf` reads of what it cites, held together under what the result names. What it cites is read only while the result itself stands. */
export async function readKeptResult<D>(state: ClientState, client: ApiClient, sourceId: string | null, investigationId: string, runId: string, displayOf: (result: AgentRunResultResponse, refs: RecordedRefs) => Promise<D>, unread: D) {
  const answer = await client.getAgentRunResult(investigationId, runId);
  if (!answer.ok) return answer;
  const failed = { ok: false as const, failure: { code: 'UNEXPECTED_FAILURE' as const } };
  const made = markUntagged(madeBy(sourceId, answer.value));
  let why = heldAccessOf(state).watched() ? (await judge(state, client, made, undefined, { arrived: true })).withheld : undefined;
  if (why === 'unchecked') return failed;
  let display = unread;
  if (why === undefined) {
    const refs = recordedRefs(state, client, () => made);
    display = await displayOf(answer.value, refs);
    // what it cites comes in several answers: every one of them has to be of what the result was made under
    if (!(await refs.stands())) {
      const since = heldAccessOf(state).standing(made);
      if (since === 'current' || since === 'unchecked') return failed;
      why = since;
      display = unread;
    }
  }
  const held = hold(made, { result: answer.value, display });
  if (why !== undefined) dropContent(held, why);
  return { ok: true as const, value: held };
}
