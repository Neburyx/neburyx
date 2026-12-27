import { describe, expect, it } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { okRun } from '../patterns/patterns-kit.js';
import { createPatternRunStore } from '../patterns/pattern-run-store.js';
import { createSavedRunStore } from '../patterns/saved/saved-run-store.js';
import { checkRefs } from './check-refs.js';
import { madeOf } from './gate.js';
import type { HeldUnder, Made } from './held-made.js';
import { OTHER_ALLOWANCE, TAGS, under } from './held-kit.js';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const failed = { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } };
const ran = { ok: true as const, value: { status: 'ok', nodes: [], edges: [], allowanceTag: TAGS.allowance, sourceTag: TAGS.identity } as never };

function asked() {
  let tags: HeldUnder | undefined = TAGS;
  return { made: (): Made => ({ sourceId: 'a', under: tags }), move: (next: HeldUnder) => (tags = next) };
}

describe('a pattern run form that keeps the result before the newest run', () => {
  it.each([
    ['under the same access', TAGS, true],
    ['under another', OTHER_ALLOWANCE, false],
  ])('keeps it, labelled with its own access, through a run that fails %s only where that is so', async (_when, next, stays) => {
    const access = asked();
    let answers = 0;
    const client = fakeClient({ runTemplate: async () => ((answers += 1) === 1 ? ran : failed) });
    const store = createPatternRunStore(client, 'a', false, access.made);
    store.run({ id: 'p', params: {} });
    await tick();
    access.move(next);
    store.run({ id: 'p', params: {} });
    await tick();
    expect(store.getState().result !== undefined).toBe(stays);
    const kept = store.getState().result;
    expect(kept === undefined ? undefined : madeOf(kept.held).under).toEqual(stays ? TAGS : undefined);
    expect(store.getState().made?.under).toEqual(next);
  });

  it('drops the saved run’s result as a run under another access starts', async () => {
    const access = asked();
    let answers = 0;
    const first = { ok: true as const, value: under(okRun(['acc-2']), TAGS) as never };
    const client = fakeClient({ runSavedPattern: async () => ((answers += 1) === 1 ? first : new Promise(() => undefined)) });
    const store = createSavedRunStore(client, 'a', false, access.made);
    store.run({ id: 'p', kind: 'preset-run' });
    await tick();
    expect(store.getState().result).toBeDefined();
    access.move(OTHER_ALLOWANCE);
    store.run({ id: 'p', kind: 'preset-run' });
    expect(store.getState().result).toBeUndefined();
  });
});

describe('a read by reference the server refuses as the access changed under it', () => {
  it('counts as reads under another access, so the record is read and the check made again', async () => {
    const client = fakeClient({ readRefs: async () => ({ ok: false, failure: { code: 'CONFLICT', message: 'x', retryable: true, traceId: 't', details: { reason: 'read-access-changed' } } }) });
    const refs = { entities: [{ sourceId: 'a', entityType: 'Kind', stableId: '1' }], edges: [], aggregates: [], derived: [] };
    expect(await checkRefs(client, { sourceId: 'a', mask: false, refs, access: 'x' })).toBe('moved');
  });
});
