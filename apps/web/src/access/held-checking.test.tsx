import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { READING_AGAIN } from '../waiting-copy.js';
import { QUIET_MS } from '../waiting.js';
import { HeldChecking } from './held-notice.js';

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
});
