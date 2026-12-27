import { act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { createClientState } from '../state/client-state.js';
import { node } from '../state/test-data.js';
import { hold, useAtOnce } from './gate.js';
import { heldRecord, TAGS } from './held-kit.js';
import { refReads } from './held-restricted-kit.js';

const show = (state: ReturnType<typeof createClientState>, id: string): unknown =>
  state.show({ id, sourceId: 'a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);

async function pressed() {
  const state = createClientState();
  state.bindSource('a');
  show(state, 'inv-1');
  const record = heldRecord(state, { restricted: true });
  await record.readAgain();
  const reads = refReads();
  const release = reads.hold();
  const held = hold({ sourceId: 'a', under: TAGS }, 'row', { named: { refs: { entities: [node('a', 'e-1').ref], edges: [], aggregates: [], derived: [] }, mask: false } });
  const effect = vi.fn();
  const refused = vi.fn();
  await act(async () => useAtOnce(state, fakeClient({ readRefs: reads.readRefs }), held, effect, refused));
  return { state, effect, refused, arrive: () => act(async () => release()) };
}

describe('a press that waits for the record', () => {
  it('does its effect where the person is still there', async () => {
    const h = await pressed();
    await h.arrive();
    expect(h.effect).toHaveBeenCalledWith('row');
  });

  it.each([
    ['another investigation of the source is opened', (state: ReturnType<typeof createClientState>) => show(state, 'inv-2')],
    ['the mask is switched', (state: ReturnType<typeof createClientState>) => state.setMask(true)],
  ])('does nothing and says nothing where %s meanwhile', async (_name, leave) => {
    const h = await pressed();
    await act(async () => leave(h.state));
    await h.arrive();
    expect(h.effect).not.toHaveBeenCalled();
    expect(h.refused).not.toHaveBeenCalled();
  });
});
