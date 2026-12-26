import type { ReadRefsRequest, ReadRefsResponse } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { ACCESS } from './held-kit.js';

/** Reads by reference that a test steers: every reference resolves unless it says otherwise. */
export function refReads() {
  const calls: ReadRefsRequest[] = [];
  const gone = new Set<string>();
  let access = ACCESS;
  let edgesGone = false;
  let failure: string | undefined;
  let gate: Promise<void> | undefined;
  const readRefs = async (request: ReadRefsRequest): Promise<ApiResult<ReadRefsResponse>> => {
    calls.push(request);
    await gate;
    if (failure !== undefined) return { ok: false, failure: { code: failure } } as ApiResult<ReadRefsResponse>;
    return { ok: true, value: { nodes: [], edges: [], missing: { entities: request.entities.filter((ref) => gone.has(ref.stableId)), edges: edgesGone ? [...request.edges, ...request.aggregates, ...request.derived] : [] }, access } };
  };
  return {
    readRefs,
    calls,
    remove: (stableId: string) => gone.add(stableId),
    removeEdges: () => (edgesGone = true),
    under: (next: string) => (access = next),
    fail: (code: string | undefined) => (failure = code),
    hold(): () => void {
      let release = (): void => undefined;
      gate = new Promise((resolve) => (release = resolve));
      return () => release();
    },
  };
}
