import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CutMark } from './cut-mark.js';

afterEach(cleanup);

describe('the Cut mark on the keyboard path of the grid', () => {
  it('opens its tip when the gridcell takes the focus, and Escape on the cell closes it without reaching the drawer', () => {
    const drawer = vi.fn();
    render(
      <div onKeyDown={drawer}>
        <div role="gridcell" data-column="note" tabIndex={-1}>
          <CutMark cut={{ limit: 1024 }} />
        </div>
      </div>,
    );
    const cell = screen.getByRole('gridcell');
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => cell.focus());
    expect(screen.getByRole('tooltip').textContent).toContain('Cut at 1,024 bytes');
    fireEvent.keyDown(cell, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(drawer).not.toHaveBeenCalled();
    fireEvent.keyDown(cell, { key: 'Escape' });
    expect(drawer).toHaveBeenCalledTimes(1);
  });

  it('closes when the cell loses the focus', () => {
    render(
      <div role="gridcell" data-column="note" tabIndex={-1}>
        <CutMark cut={{ limit: 1024 }} />
      </div>,
    );
    const cell = screen.getByRole('gridcell');
    act(() => cell.focus());
    expect(screen.getByRole('tooltip')).toBeTruthy();
    act(() => cell.blur());
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
