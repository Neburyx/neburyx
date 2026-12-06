import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import type { AssistantThreadResponse, ReadRefsResponse } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { edge, key, node, ref, result } from '../state/test-data.js';
import { elementKey } from '../state/keys.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { bindAssistantPanel } from './assistant-binder.js';
import { harness, RECORD, REFUSE, type ReadRefsCall } from './assistant-kit.js';
import { ASSISTANT_COPY } from './copy.js';

afterEach(cleanup);

const ok = <T,>(value: T): ApiResult<T> => ({ ok: true, value });
const failed = (): ApiResult<ReadRefsResponse> => ({ ok: false, failure: { code: 'INTERNAL_ERROR', message: 'no', retryable: true, traceId: 'tr-1' } });
const A = ref('a', 'type-a', 'ent-1');
const B = ref('a', 'type-a', 'ent-2');
const EDGE = edge('a', 'rel-1', 'ent-1', 'ent-2');
const STORED: AssistantThreadResponse = {
  turns: [{ id: '0192f000-0000-7000-8000-000000000001', seq: 1, at: '2026-11-18T10:00:00.000Z', route: 'view', outcome: 'answered', citedElements: 3, steps: 0, question: 'What links them?', answer: { blocks: [{ kind: 'sentences', items: [{ item: { state: 'text', text: 'They are linked.' }, cites: [A, B, EDGE.ref] }] }] } }],
  earlierTurns: 0,
  previousThreadClearedAt: null,
};
const read = (over: Partial<ReadRefsResponse> = {}): ApiResult<ReadRefsResponse> => ok({ nodes: [{ ...node('a', 'ent-1'), display: { title: 'Account One', type: 'type-a' } }, node('a', 'ent-2')], edges: [EDGE], missing: { entities: [], edges: [] }, ...over });
const deferred = <T,>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

function openRaw(refs: ReadRefsCall, drawn = false) {
  const h = harness(async () => ok(REFUSE), 1000, async () => ok(STORED), false, refs);
  if (drawn) h.state.show({ id: 'inv-2', sourceId: 'a', record: RECORD, resultKeys: [key('a')], nodeRefs: [A, B], edgeRefs: [EDGE.ref] }, [{ key: key('a'), result: result('a', ['ent-1', 'ent-2'], [['rel-1', 'ent-1', 'ent-2']]) }]);
  const stop = bindAssistantPanel(h.state, createPanelRegistry(), h.session);
  render(h.tree());
  return { ...h, stop };
}
const toggle = async () => userEvent.click(await screen.findByRole('button', { name: new RegExp(`^${ASSISTANT_COPY.sources} · 3`) }));

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

const open = (refs: ReadRefsCall, drawn = false) => {
  const opened = openRaw(refs, drawn);
  stops.push(opened.stop);
  return opened;
};

describe('the Sources of a stored answer that cite an element holding a cut value', () => {
  const cutNode = (id: string, extra: object) => ({ ...node('a', id), display: { title: `Account ${id}`, type: 'type-a' }, ...extra });
  const cutProperty = { key: 'note', value: 'Dear', dataClass: 'text' as const, masked: false, truncated: { limit: 1024 } };
  const maskedCut = { key: 'note', value: 'J•••', dataClass: 'text' as const, masked: true, truncated: { limit: 1024 } };

  it('shows "Has a value cut at 1,024 bytes" on the row of the element and on no other, and the row still selects the element', async () => {
    const h = open(async () => read({ nodes: [cutNode('ent-1', { properties: [cutProperty] }), cutNode('ent-2', { properties: [] })] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    const rows = await screen.findAllByRole('button', { name: new RegExp(`^${ASSISTANT_COPY.sources}: `) });
    expect(rows.filter((row) => row.textContent?.includes('Has a value cut at 1,024 bytes'))).toHaveLength(1);
    await userEvent.click(rows[0] as HTMLElement);
    expect([...h.state.presentation.view.getState().selection]).toEqual([elementKey(A)]);
  });

  it('shows the chip for a title that was cut, with the limit the element carries', async () => {
    open(async () => read({ nodes: [cutNode('ent-1', { display: { title: 'Account ent-1', type: 'type-a', truncated: { limit: 2048 } } }), cutNode('ent-2', {})] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    expect(await screen.findByText('Title cut at 2,048 bytes')).toBeTruthy();
    expect(screen.queryByText(/Has a value cut/)).toBeNull();
  });

  it('shows no chip for a masked value, a whole element or an element the read did not return', async () => {
    const h = open(async () => read({ nodes: [cutNode('ent-1', { properties: [maskedCut] })] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    await screen.findAllByRole('button', { name: new RegExp(`^${ASSISTANT_COPY.sources}: `) });
    expect(screen.queryByText(/Has a value cut/)).toBeNull();
    expect(h.askedRefs.length).toBeGreaterThan(0);
  });
  it('draws the chip under the row, as its own block, and says the counts and labels are the read\'s', async () => {
    open(async () => read({ nodes: [cutNode('ent-1', { properties: [cutProperty] }), cutNode('ent-2', { properties: [] })] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    const chip = await screen.findByText('Has a value cut at 1,024 bytes');
    expect(chip.classList.contains('assistant-source-cut')).toBe(true);
    expect(screen.getByText('Counts and labels in this answer are as the read returned them.')).toBeTruthy();
  });

  it('adds no such line when no cited element has a cut value', async () => {
    open(async () => read({ nodes: [cutNode('ent-1', { properties: [] })] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    await screen.findAllByRole('button', { name: new RegExp(`^${ASSISTANT_COPY.sources}: `) });
    expect(screen.queryByText(/Counts and labels in this answer/)).toBeNull();
  });
});

describe('the Sources of a stored answer that cite an element whose title was cut', () => {
  const titleCut = { title: 'Account ent', type: 'type-a', truncated: { limit: 1024 } };
  const cutProperty = { key: 'note', value: 'Dear', dataClass: 'text' as const, masked: false, truncated: { limit: 1024 } };
  const maskedCut = { key: 'note', value: 'J•••', dataClass: 'text' as const, masked: true, truncated: { limit: 1024 } };
  const withTitle = (extra: object = {}) => ({ ...node('a', 'ent-1'), display: titleCut, ...extra });
  const rowsOf = async () => screen.findAllByRole('button', { name: new RegExp(`^${ASSISTANT_COPY.sources}: `) });

  it('shows no chip and no cut line for a whole title, a property cut alone shows its own chip, and an element the read did not return shows neither', async () => {
    open(async () => read({ nodes: [{ ...node('a', 'ent-1'), properties: [cutProperty] }] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    await rowsOf();
    expect(screen.queryByText(/Title cut at/)).toBeNull();
    expect(screen.getByText('Has a value cut at 1,024 bytes')).toBeTruthy();
    expect(screen.queryByText(/Only the start of this title/)).toBeNull();
  });

  it('shows no title chip for a masked element or one the read did not return', async () => {
    open(async () => read({ nodes: [{ ...node('a', 'ent-1'), properties: [maskedCut] }] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    const rows = await rowsOf();
    expect(screen.queryByText(/Title cut at/)).toBeNull();
    expect(rows.some((row) => row.textContent?.includes(ASSISTANT_COPY.sourceUnavailable))).toBe(true);
    expect(screen.queryByText(/Counts and labels in this answer/)).toBeNull();
  });

  it('shows the title chip, the hover and the accessible name with the limit the element carries, and the line once under the sources, and the row still selects the element', async () => {
    const h = open(async () => read({ nodes: [withTitle(), withTitle({ ...node('a', 'ent-2'), display: { ...titleCut, title: 'Other ent' } })] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    const rows = await rowsOf();
    const row = rows[0] as HTMLElement;
    expect(row.textContent).toContain('Account ent…');
    expect(row.textContent).toContain('Title cut at 1,024 bytes');
    expect(row.getAttribute('title')).toBe('Select on graph\nTitle cut at 1,024 bytes. Only the start of this title was read. The canvas shows the start only.');
    expect(row.getAttribute('aria-label')).toContain('Title cut at 1,024 bytes. Only the start of this title was read. The canvas shows the start only.');
    expect(screen.getAllByText('Counts and labels in this answer are as the read returned them.')).toHaveLength(1);
    await userEvent.click(row);
    expect([...h.state.presentation.view.getState().selection]).toEqual([elementKey(A)]);
  });

  it('shows only the title chip for an element with a cut title and a cut property', async () => {
    open(async () => read({ nodes: [withTitle({ properties: [cutProperty] })] }), true);
    await screen.findByText('They are linked.');
    await toggle();
    await rowsOf();
    expect(screen.getAllByText('Title cut at 1,024 bytes')).toHaveLength(1);
    expect(screen.queryByText(/Has a value cut/)).toBeNull();
  });
});
