import type { InvestigationSourceState } from '@neburyx/contracts';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { bindEvidencePanel } from '../evidence/evidence-binder.js';
import { detailOf } from '../evidence/evidence-kit.js';
import { chooseEnd, edgeOf, nodeRef, okPaths, openPaths, pathsWorkspace, settle, typesGroup, type PathsKit } from './paths-kit.js';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const LINE = 'This source changed. No source reads run.';
const find = (): HTMLButtonElement => screen.getByRole('button', { name: 'Find paths' });
const field = (label: string): HTMLInputElement | HTMLSelectElement => {
  const found = screen.getByLabelText(label);
  if (found instanceof HTMLInputElement || found instanceof HTMLSelectElement) return found;
  throw new Error(`${label} is not a field`);
};
const toggle = (): HTMLButtonElement => screen.getByRole('button', { name: /^Allowed relationships/ });

function changeSource(kit: PathsKit, sourceState: InvestigationSourceState): void {
  act(() => kit.state.describeInvestigation({ title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' }, sourceState, startingEntity: { entityType: 'kind-a', stableId: 'acc-1' } }));
}

async function searched(kit: PathsKit): Promise<void> {
  await openPaths();
  chooseEnd('From', 'acc-1');
  chooseEnd('To', 'acc-2');
  await userEvent.click(find());
  await settle();
  expect(kit.sent).toHaveLength(1);
}

function expectOff(control: HTMLElement, line: HTMLElement): void {
  expect(control.matches(':disabled')).toBe(true);
  expect(control.getAttribute('aria-describedby')).toBe(line.id);
}

describe.each(['repointed', 'removed'] as const)('an open Paths panel when the source is %s', (sourceState) => {
  it('turns off every field, the open relationship menu and Find paths, says why under Find paths, and keeps the result', async () => {
    const kit = await pathsWorkspace({ find: async () => ({ ok: true, value: okPaths([['acc-1', 'acc-2'], ['acc-1', 'dev-1', 'acc-2']]) }) });
    await searched(kit);
    const menu = typesGroup();
    changeSource(kit, sourceState);
    await settle();
    const line = screen.getByText(LINE);
    for (const label of ['From', 'To', 'Max hops', 'Direction', 'Result cap']) expectOff(field(label), line);
    expectOff(toggle(), line);
    const boxes = within(menu).queryAllByRole('checkbox');
    // a removed source has no profile, so its menu lists no type
    if (sourceState === 'repointed') expect(boxes.length).toBeGreaterThan(0);
    for (const box of boxes) expectOff(box, line);
    expectOff(find(), line);
    expect(line.classList.contains('search-panel-note')).toBe(true);
    expect(line.previousElementSibling?.contains(find())).toBe(true);
    expect(screen.queryByText('Choose at least one relationship type.')).toBeNull();
    expect(screen.getByText('2 paths · 0.42 s · cap not reached')).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Paths found' })).getAllByRole('heading')).toHaveLength(2);
  });

  it('sends nothing and changes nothing when a disabled control is pressed, typed in or keyed', async () => {
    const kit = await pathsWorkspace({ find: async () => ({ ok: true, value: okPaths([['acc-1', 'acc-2']]) }) });
    await searched(kit);
    changeSource(kit, sourceState);
    await settle();
    await userEvent.click(find());
    fireEvent.keyDown(find(), { key: 'Enter' });
    await userEvent.type(field('From'), 'far');
    await userEvent.click(toggle());
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 400))));
    await settle();
    expect(kit.sent).toHaveLength(1);
    expect(kit.searches).toEqual([]);
    expect(field('From').value).toBe('acc-1');
    expect(screen.queryByRole('group', { name: 'Allowed relationships' })).toBeNull();
    expect(screen.getByRole('list', { name: 'Paths found' })).toBeTruthy();
  });

  it('gives the line, not the form reason, on a form with no ends chosen', async () => {
    const kit = await pathsWorkspace();
    await openPaths();
    expect(screen.getByText('Choose where the paths start.')).toBeTruthy();
    changeSource(kit, sourceState);
    await settle();
    expect(screen.queryByText('Choose where the paths start.')).toBeNull();
    expect(find().getAttribute('aria-describedby')).toBe(screen.getByText(LINE).id);
  });

  it('turns off the Retry of a failed search for paths', async () => {
    let answers = 0;
    const kit = await pathsWorkspace({ find: async () => (answers++ === 0 ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : { ok: true, value: okPaths([['acc-1', 'acc-2']]) }) });
    await openPaths();
    chooseEnd('From', 'acc-1');
    chooseEnd('To', 'acc-2');
    await userEvent.click(find());
    await settle();
    changeSource(kit, sourceState);
    await settle();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expectOff(retry, screen.getByText(LINE));
    await userEvent.click(retry);
    await settle();
    expect(kit.sent).toHaveLength(1);
  });

  it.each(['From', 'To'] as const)('turns off the Try again of a failed search of %s', async (label) => {
    const kit = await pathsWorkspace({ search: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }) });
    await openPaths();
    fireEvent.change(field(label), { target: { value: 'far' } });
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 300))));
    await settle();
    expect(kit.searches).toHaveLength(1);
    changeSource(kit, sourceState);
    await settle();
    const retry = screen.getByRole('alert').parentElement?.querySelector('button');
    if (retry === null || retry === undefined) throw new Error('no Try again');
    expectOff(retry, screen.getByText(LINE));
    await userEvent.click(retry);
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 300))));
    expect(kit.searches).toHaveLength(1);
  });

  it('keeps the evidence link of a step whose evidence was read before, and shows the others as text', async () => {
    const reads: string[] = [];
    const kit = await pathsWorkspace({
      find: async () => ({ ok: true, value: okPaths([['acc-1', 'acc-2', 'dev-1']], {}, ['REC-1']) }),
      getEdge: async (ref) => (reads.push('stableId' in ref ? ref.stableId : ''), { ok: true, value: detailOf(edgeOf({ from: nodeRef('acc-1'), to: nodeRef('acc-2') }, ['REC-1'])) }),
    });
    act(() => void bindEvidencePanel(kit.state, kit.panels, kit.evidence));
    await searched(kit);
    await userEvent.click(screen.getByRole('button', { name: /Path 1/ }));
    await settle();
    await userEvent.click(screen.getByRole('button', { name: 'Add to graph' }));
    await settle();
    const [first] = screen.getAllByRole('button', { name: 'Evidence · REC-1 ↗' });
    if (first === undefined) throw new Error('no evidence link');
    await userEvent.click(first);
    await settle();
    expect(reads).toEqual(['e-acc-1-acc-2']);
    changeSource(kit, sourceState);
    await settle();
    const steps = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem');
    const [read, unread] = steps;
    if (read === undefined || unread === undefined) throw new Error('two steps are expected');
    expect(within(read).getByRole('button', { name: 'Evidence · REC-1 ↗' })).toBeTruthy();
    expect(within(unread).queryByRole('button')).toBeNull();
    expect(within(unread).getByText('Evidence · REC-1')).toBeTruthy();
  });

  it('moves the focus to the close button when the control that had it is turned off', async () => {
    const kit = await pathsWorkspace();
    await openPaths();
    field('Max hops').focus();
    changeSource(kit, sourceState);
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close Paths' }));
  });

  it('gives every control back its own state when the source is available again', async () => {
    const kit = await pathsWorkspace();
    await openPaths();
    const types = within(typesGroup());
    await userEvent.click(types.getByRole('checkbox', { name: 'link-a' }));
    await userEvent.click(types.getByRole('checkbox', { name: 'link-b' }));
    changeSource(kit, sourceState);
    await settle();
    changeSource(kit, 'available');
    await settle();
    expect(screen.queryByText(LINE)).toBeNull();
    for (const label of ['From', 'To', 'Max hops', 'Direction', 'Result cap']) expect(field(label).disabled).toBe(false);
    expect(find().disabled).toBe(true);
    expect(screen.getByText('Choose where the paths start.')).toBeTruthy();
  });
});

describe('an open Paths panel when the source is removed', () => {
  it('reads None for the allowed relationships, as the profile is gone', async () => {
    const kit = await pathsWorkspace({ find: async () => ({ ok: true, value: okPaths([['acc-1', 'acc-2']]) }) });
    await searched(kit);
    changeSource(kit, 'removed');
    await settle();
    expect(toggle().textContent).toBe('None');
  });
});
