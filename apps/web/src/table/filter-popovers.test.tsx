import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DateFilterPopover, FilterFunnel, NumberFilterPopover, TextFilterPopover, ValuesFilterPopover } from './filter-popovers.js';

describe('the funnel of a heading', () => {
  it('is named by its column, says when its filter is active, and says whether its popover is open', () => {
    const { rerender } = render(<FilterFunnel column="Type" active={false} open={false} onToggle={() => undefined} />);
    const funnel = screen.getByRole('button', { name: 'Filter Type' });
    expect(funnel.getAttribute('aria-expanded')).toBe('false');
    expect(funnel.hasAttribute('data-active')).toBe(false);
    rerender(<FilterFunnel column="Type" active open onToggle={() => undefined} />);
    const active = screen.getByRole('button', { name: 'Filter Type, active' });
    expect(active.getAttribute('aria-expanded')).toBe('true');
    expect(active.hasAttribute('data-active')).toBe(true);
  });
});

describe('the text filter popover', () => {
  it('is a dialog titled by its column, with a Contains field and Clear', () => {
    const typed = vi.fn();
    const cleared = vi.fn();
    render(<TextFilterPopover column="Entity" text="AC-" style={{}} onText={typed} onClear={cleared} />);
    expect(screen.getByRole('dialog', { name: 'Entity · text' })).toBeTruthy();
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Contains' });
    expect(field.value).toBe('AC-');
    fireEvent.change(field, { target: { value: 'AC-1' } });
    expect(typed).toHaveBeenCalledWith('AC-1');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(cleared).toHaveBeenCalledOnce();
  });
});

describe('the range popovers', () => {
  it('title a number range by its column and unit, with Minimum, Maximum and the rule for rows with no value', () => {
    const low = vi.fn();
    render(<NumberFilterPopover column="balance" unit="USD" low="" high="5,000" style={{}} onLow={low} onHigh={() => undefined} onClear={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'balance · USD' })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Maximum' }).value).toBe('5,000');
    fireEvent.change(screen.getByRole('textbox', { name: 'Minimum' }), { target: { value: '1,000' } });
    expect(low).toHaveBeenCalledWith('1,000');
    expect(screen.getByText('Rows with no value are left out.')).toBeTruthy();
  });

  it('give a date range From and To, each "Any time" while empty, and the note on how times are read', () => {
    render(<DateFilterPopover column="Last observed (UTC)" low="" high="" note="Times are UTC." style={{}} onLow={() => undefined} onHigh={() => undefined} onClear={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'Last observed (UTC)' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'From' }).getAttribute('placeholder')).toBe('Any time');
    expect(screen.getByRole('textbox', { name: 'To' }).getAttribute('placeholder')).toBe('Any time');
    expect(screen.getByText('Times are UTC.')).toBeTruthy();
  });
});

describe('the values popover', () => {
  it('lists each value with its loaded count, names the blanks in the table\'s words, and ticks and unticks a choice', () => {
    const chosen = vi.fn();
    render(
      <ValuesFilterPopover
        column="Type"
        entries={[
          { choice: { value: 'Kind one' }, count: 2 },
          { choice: { blank: 'notMapped' }, count: 1 },
        ]}
        chosen={[{ value: 'Kind one' }]}
        style={{}}
        onChosen={chosen}
        onClear={() => undefined}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Type · values' })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Kind one' }).checked).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'not mapped' }));
    expect(chosen).toHaveBeenLastCalledWith([{ value: 'Kind one' }, { blank: 'notMapped' }]);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kind one' }));
    expect(chosen).toHaveBeenLastCalledWith([]);
    expect(screen.getByText('Counts are loaded rows')).toBeTruthy();
  });
});
