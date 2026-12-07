import type { AgentRunResultResponse } from '@neburyx/contracts';
import { edgeKey, elementKey } from '../state/keys.js';
import { edge, node } from '../state/test-data.js';
import type { DisplayEntry, LeadsDisplay } from './lead-model.js';

type Lead = AgentRunResultResponse['leads'][number];

export const SOURCE = 'source-1';
export const RUN_ID = '00000000-0000-4000-8000-000000000001';

/** The route's key of a synthetic entity of type `type-a`. */
export const entityKey = (stableId: string): string => elementKey(node(SOURCE, stableId).ref);

/** The route's key of a synthetic stored relationship between two entities of type `type-a`. */
export const relationshipKey = (stableId: string, from: string, to: string): string => edgeKey(edge(SOURCE, stableId, from, to).ref);

export function leadOf(rank: number, references: readonly string[], extra: Partial<Lead> = {}): Lead {
  const [subject] = references;
  return {
    rank,
    reason: 'shared-connection',
    text: 'These elements share a connection: at least 2 elements.',
    partial: false,
    notDone: [],
    count: { quality: 'lowerBound', value: references.length },
    subject: subject ?? entityKey('none'),
    references: [...references],
    ...extra,
  };
}

export function resultOf(leads: readonly Lead[], extra: Partial<AgentRunResultResponse> = {}): AgentRunResultResponse {
  return {
    runId: RUN_ID,
    state: 'finished',
    planVersion: 'plan-1',
    partial: false,
    usage: { reads: { used: 3, limit: 40 } },
    bounds: { hops: 2, windowsDays: [] },
    leads: [...leads],
    steps: [],
    patterns: [],
    ...extra,
  };
}

/** A display read that returned every entity named, titled by its stable ID. */
export function displayOf(stableIds: readonly string[], titles: Readonly<Record<string, { readonly title: string; readonly masked?: true }>> = {}): Map<string, DisplayEntry> {
  const entries = new Map<string, DisplayEntry>();
  for (const stableId of stableIds) {
    const shown = node(SOURCE, stableId);
    const title = titles[stableId];
    entries.set(entityKey(stableId), {
      kind: 'node',
      node: title === undefined ? shown : { ...shown, display: { ...shown.display, title: title.title, ...(title.masked === undefined ? {} : { masked: title.masked }) } },
    });
  }
  return entries;
}

export const noDisplay: LeadsDisplay = new Map();
