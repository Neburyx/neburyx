import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIVE_TEXT_DELAY_MS, LiveStatus, NO_MESSAGE } from './live-status.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('the live status of the leads', () => {
  it('mounts empty and puts a message in only after the delay, in the same element', () => {
    vi.useFakeTimers();
    render(<LiveStatus message={{ text: 'Added 1 entity.', serial: 1 }} />);
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    act(() => vi.advanceTimersByTime(LIVE_TEXT_DELAY_MS - 1));
    expect(region.textContent).toBe('');
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole('status')).toBe(region);
    expect(region.textContent).toBe('Added 1 entity.');
  });

  it('empties the region for a new message with the same words, then says them again', () => {
    vi.useFakeTimers();
    const view = render(<LiveStatus message={{ text: 'Selected.', serial: 1 }} />);
    act(() => vi.advanceTimersByTime(LIVE_TEXT_DELAY_MS));
    const region = screen.getByRole('status');
    view.rerender(<LiveStatus message={{ text: 'Selected.', serial: 2 }} />);
    expect(region.textContent).toBe('');
    act(() => vi.advanceTimersByTime(LIVE_TEXT_DELAY_MS));
    expect(region.textContent).toBe('Selected.');
  });

  it('says nothing for no message, and a later message replaces one still waiting', () => {
    vi.useFakeTimers();
    const view = render(<LiveStatus message={NO_MESSAGE} />);
    act(() => vi.advanceTimersByTime(LIVE_TEXT_DELAY_MS));
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('');
    view.rerender(<LiveStatus message={{ text: 'First.', serial: 1 }} />);
    view.rerender(<LiveStatus message={{ text: 'Second.', serial: 2 }} />);
    act(() => vi.advanceTimersByTime(LIVE_TEXT_DELAY_MS));
    expect(region.textContent).toBe('Second.');
  });
});
