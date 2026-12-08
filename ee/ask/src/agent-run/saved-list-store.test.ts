import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { entityViewKey, type SavedCheckedListDocument } from '@neburyx/contracts';
import * as store from './saved-list-store.js';

const RUN = '0192f000-0000-7000-8000-00000000c0de';

const document: SavedCheckedListDocument = {
  listId: '0192f000-0000-7000-8000-0000000000f1',
  savedBy: '0192f000-0000-7000-8000-000000000001',
  savedAt: '2026-12-03T22:14:00.000Z',
  runId: RUN,
  runShortId: RUN.slice(0, 8),
  sourceId: 'alpha',
  bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: 'plan.1', sourceIdentity: 'i1' },
  runState: 'finished',
  references: [entityViewKey({ sourceId: 'alpha', entityType: 'TypeA', stableId: 'a-1' })],
  items: [{ check: { checkId: 'read-selection', version: { plan: 'plan.1' }, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }] }, refs: [0] }],
};

/** The same document with every object's keys written in reverse order. */
function reversed(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversed);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).reverse().map(([key, entry]) => [key, reversed(entry)]));
  return value;
}

describe('the content hash of a saved list', () => {
  it('is the hash of the canonical form, whatever the key order', () => {
    const canonical = store.canonicalJson(document);
    expect(canonical).toBe(JSON.stringify(JSON.parse(canonical)));
    expect(canonical.startsWith('{"bindings":{"mappingVersion":"m1","mask":false,')).toBe(true);
    expect(store.contentHashOf(document)).toBe(createHash('sha256').update(canonical).digest('hex'));
    expect(store.canonicalJson(reversed(document))).toBe(canonical);
    expect(store.contentHashOf({ ...document, savedAt: '2026-12-03T22:15:00.000Z' })).not.toBe(store.contentHashOf(document));
  });

  it('offers no read by a list identifier and no update', () => {
    expect(Object.keys(store).sort()).toEqual(['SavedListStoreError', 'SavedListTakenError', 'canonicalJson', 'contentHashOf', 'createPgSavedListStore']);
  });
});
