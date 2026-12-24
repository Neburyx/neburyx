import { act, cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openBuiltIn, patternsWorkspace, settle, type PatternsKit } from './patterns-kit.js';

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
});
