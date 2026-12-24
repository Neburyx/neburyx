import { act, cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listed, openBuiltIn, openPatterns, patternsWorkspace, settle, type PatternsKit } from './patterns-kit.js';
import { withDefinition } from './library/library-kit.js';

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const WORDS = 'Not available in oversight. You can explore, but cannot save, export or use AI features.';

const asOversight = (kit: PatternsKit) => {
  const { record } = kit.state.investigation.getState();
  if (record === null) throw new Error('nothing is shown');
  act(() => kit.state.describeInvestigation({ ...record, readOnly: true, viewOnly: true, oversight: true }));
};

const locked = (name: string): HTMLElement => {
  const button = screen.getByRole<HTMLButtonElement>('button', { name });
  expect(button.getAttribute('aria-disabled')).toBe('true');
  expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe(WORDS);
  return button;
};

describe('patterns over another person\'s investigation', () => {
  it('runs a built-in pattern, and locks saving it on the form and on the result', async () => {
    const kit = await patternsWorkspace();
    asOversight(kit);
    await openBuiltIn();
    await userEvent.click(locked('Save pattern'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Run pattern' }));
    await settle();
    expect(kit.sent).toHaveLength(1);
    await userEvent.click(locked('Save…'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(kit.patternCalls.filter((call) => call.method !== 'listPatterns')).toEqual([]);
  });

  it('offers a saved, a shared and a built-in pattern to run and nothing else, and sends no change of any', async () => {
    const items = [listed({ id: '0192f000-0000-7000-8000-000000000001', name: 'Mine' }), listed({ id: '0192f000-0000-7000-8000-000000000002', name: 'Theirs', visibility: 'shared', ownedByYou: false, owner: { name: 'Maya Chen' } })];
    const kit = await patternsWorkspace({ list: async () => ({ ok: true, value: withDefinition() }), patterns: { listPatterns: async () => ({ ok: true, value: { items, nextCursor: null } }) } });
    asOversight(kit);
    await openPatterns();
    await settle();
    for (const name of ['Mine', 'Theirs', 'Fan-out']) expect(screen.getByText(name)).toBeTruthy();
    const menus = screen.getAllByRole('button', { name: /^More: / });
    expect(menus.map((more) => more.getAttribute('aria-label')?.replace('More: ', '')).sort()).toEqual(['Fan-out', 'Mine', 'Theirs']);
    for (const more of menus) {
      await userEvent.click(more);
      expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Run']);
      await userEvent.keyboard('{Escape}');
    }
    expect(screen.queryByRole('button', { name: /New pattern/ })).toBeNull();
    expect(kit.patternCalls.filter((call) => call.method !== 'listPatterns')).toEqual([]);
  });

  it('offers no new pattern where the person has none of their own', async () => {
    const kit = await patternsWorkspace();
    asOversight(kit);
    await openPatterns();
    await settle();
    expect(screen.getByRole('button', { name: 'Shared devices' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /New pattern/ })).toBeNull();
  });
});
