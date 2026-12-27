import type { EvidencePackListItem, EvidencePackSummary } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { saveArrived, type Released } from './file-held.js';
import { hold, madeBy, type Held } from './gate.js';
import { askedOnce } from './held-access.js';

export interface PackRow {
  readonly id: string;
  readonly held: Held<EvidencePackListItem>;
}

export async function readPacks(client: ApiClient, page: Parameters<ApiClient['listEvidencePacks']>[0], signal?: AbortSignal) {
  const result = await client.listEvidencePacks(page, signal);
  if (!result.ok) return result;
  const { items, ...rest } = result.value;
  return { ok: true as const, value: { ...rest, rows: items.map((item): PackRow => ({ id: item.packId, held: hold(madeBy(item.sourceId, item), item) })) } };
}

export async function readPackSummary(client: ApiClient, packId: string, signal: AbortSignal | undefined, sourceId: string | undefined): Promise<ApiResult<Held<EvidencePackSummary>>> {
  const result = await client.evidencePackSummary(packId, signal, sourceId);
  return result.ok ? { ok: true, value: hold(madeBy(sourceId ?? result.value.sourceId, result.value), result.value) } : result;
}

/** A listed pack's row says only who could list it, so its download is asked for again at each press and nothing of it is kept. */
export async function downloadListedPack(state: ClientState | undefined, client: ApiClient, packId: string, sourceId: string | undefined, signal: AbortSignal): Promise<ApiResult<Released>> {
  const made = state === undefined || sourceId === undefined ? undefined : askedOnce(state, sourceId);
  const result = await client.downloadEvidencePack(packId, signal, sourceId);
  if (!result.ok) return result;
  return { ok: true, value: await saveArrived(state, made, result.value, () => !signal.aborted) };
}
