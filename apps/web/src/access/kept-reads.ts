import type { ApiClient } from '../api/client.js';
import type { Held } from './gate.js';
import { keepReply } from './kept.js';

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
