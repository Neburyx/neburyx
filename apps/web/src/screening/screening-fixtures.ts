import type { ScreeningElement, ScreeningResponse } from '@neburyx/contracts';
import { elementKey } from '../state/keys.js';
import { ref } from '../state/test-data.js';

export const ID = '11111111-1111-4111-8111-111111111111';
export const keyOf = (stableId: string, type = 'type-a'): string => elementKey(ref('a', type, stableId));

const exact = (value: number, scope = 'elements') => ({ quality: 'exact' as const, value, scope });

export const LIST_ONE = { listId: 'list-one', version: 'v3', provenance: { source: 'An invented export', publishedAt: '2026-11-12T00:00:00Z' }, sha256: 'a'.repeat(64), entryCount: { quality: 'exact' as const, value: 1204, scope: 'entries' }, loadedAt: '2026-11-20T09:00:00Z' };
export const LIST_TWO = { listId: 'list-two', version: 'v14', provenance: { source: 'An invented sample' }, sha256: 'b'.repeat(64), entryCount: { quality: 'exact' as const, value: 3816, scope: 'entries' }, loadedAt: '2026-11-24T09:00:00Z' };

export const match = (listId: string, version: string, entryId: string, explanation: string, kind: 'name' | 'identifier' = 'name') => ({
  listId,
  version,
  provenance: { source: 'An invented export' },
  entryId,
  term: kind === 'name' ? { kind } : { kind, identifierKind: 'kind-a' },
  score: 1,
  reasons: [{ code: explanation.includes('words') ? 'token-order' : 'exact' }],
  explanation,
});

export const element = (stableId: string, over: Partial<ScreeningElement> = {}): ScreeningElement => ({
  key: keyOf(stableId),
  entityType: 'type-a',
  state: 'screened',
  notCompared: [],
  matches: [],
  matchedCount: 0,
  ...over,
});

type Counted = ScreeningResponse & { coverage: Extract<ScreeningResponse['coverage'], { readonly matches: unknown }> };

export function result(elements: readonly ScreeningElement[], over: Partial<Counted> = {}): Counted {
  const total = elements.reduce((sum, item) => sum + item.matchedCount, 0);
  const shown = elements.reduce((sum, item) => sum + item.matches.length, 0);
  const count = (state: ScreeningElement['state']) => elements.filter((item) => item.state === state).length;
  return {
    screeningId: ID,
    lists: [LIST_ONE, LIST_TWO],
    elements: [...elements],
    coverage: {
      screened: exact(count('screened')),
      partlyScreened: exact(count('partly-screened')),
      matched: exact(elements.filter((item) => item.matchedCount > 0).length),
      skipped: exact(count('skipped')),
      skippedByReason: {},
      notReached: exact(count('not-reached')),
      matches: exact(total, 'matches'),
      matchCap: 10,
      matchesNotShown: exact(total - shown, 'matches'),
      comparisons: { spent: 40, budget: 1_000_000 },
      complete: true,
    },
    ...over,
  };
}
