import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READING_AGAIN } from '../waiting-copy.js';
import { QUIET_MS } from '../waiting.js';
import { HeldChecking } from './held-notice.js';
import { OnScreenProvider } from './on-screen.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('what stands while something kept is checked', () => {
  it('is nothing for the first half second, then the loading words, announced once', () => {
    const view = render(<HeldChecking />);
    act(() => vi.advanceTimersByTime(QUIET_MS - 1));
    expect(view.container.textContent).toBe('');
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toBe(READING_AGAIN);
  });

  it('counts the half second from when the view is on screen, again each time it comes back', () => {
    const shown = (onScreen: boolean) => (
      <OnScreenProvider value={onScreen}>
        <HeldChecking />
      </OnScreenProvider>
    );
    const view = render(shown(false));
    act(() => vi.advanceTimersByTime(QUIET_MS * 2));
    expect(view.container.textContent).toBe('');
    view.rerender(shown(true));
    expect(view.container.textContent).toBe('');
    act(() => vi.advanceTimersByTime(QUIET_MS));
    expect(screen.getByRole('status').textContent).toBe(READING_AGAIN);
    view.rerender(shown(false));
    view.rerender(shown(true));
    expect(view.container.textContent).toBe('');
  });
});
