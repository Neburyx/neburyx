import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRef } from 'react';
import { DateFilterPopover, FilterFunnel, NumberFilterPopover, TextFilterPopover, ValuesFilterPopover, type PopoverChrome } from './filter-popovers.js';

const chrome = (overrides: Partial<PopoverChrome> = {}): PopoverChrome => ({ style: {}, funnel: createRef<HTMLElement>(), onClose: () => undefined, onDismiss: () => undefined, ...overrides });

describe('the funnel of a heading', () => {
  it('is named by its column, says when its filter is active, and says whether its popover is open', () => {
    const { rerender } = render(<FilterFunnel id="c" column="Type" active={false} open={false} onToggle={() => undefined} />);
    const funnel = screen.getByRole('button', { name: 'Filter Type' });
    expect(funnel.getAttribute('aria-expanded')).toBe('false');
    expect(funnel.hasAttribute('data-active')).toBe(false);
    rerender(<FilterFunnel id="c" column="Type" active open onToggle={() => undefined} />);
    const active = screen.getByRole('button', { name: 'Filter Type, active' });
    expect(active.getAttribute('aria-expanded')).toBe('true');
    expect(active.hasAttribute('data-active')).toBe(true);
  });
});

describe('the text filter popover', () => {
  it('is a dialog titled by its column, with a Contains field and Clear', () => {
    const typed = vi.fn();
    const cleared = vi.fn();
    render(<TextFilterPopover column="Entity" text="AC-" chrome={chrome()} onText={typed} onClear={cleared} />);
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
    render(<NumberFilterPopover column="balance" unit="USD" low="" high="5,000" chrome={chrome()} onLow={low} onHigh={() => undefined} onClear={() => undefined} />);
    expect(screen.getByRole('dialog', { name: 'balance · USD' })).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Maximum' }).value).toBe('5,000');
    fireEvent.change(screen.getByRole('textbox', { name: 'Minimum' }), { target: { value: '1,000' } });
    expect(low).toHaveBeenCalledWith('1,000');
    expect(screen.getByText('Rows with no value are left out.')).toBeTruthy();
  });

  it('give a date range From and To, each "Any time" while empty, and the note on how times are read', () => {
    render(<DateFilterPopover column="Last observed (UTC)" low="" high="" note="Times are UTC." chrome={chrome()} onLow={() => undefined} onHigh={() => undefined} onClear={() => undefined} />);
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
        chrome={chrome()}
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

describe('how a popover takes and gives back focus', () => {
  it('puts focus on its first control when it opens: Contains, Minimum, From, the first choice', () => {
    const { unmount } = render(<TextFilterPopover column="Entity" text="" chrome={chrome()} onText={() => undefined} onClear={() => undefined} />);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Contains' }));
    unmount();
    render(<ValuesFilterPopover column="Type" entries={[{ choice: { value: 'Kind one' }, count: 1 }]} chosen={[]} chrome={chrome()} onChosen={() => undefined} onClear={() => undefined} />);
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Kind one' }));
  });

  it('closes onto the funnel with Esc, and Shift+Tab from the first control goes back to the funnel without closing', () => {
    const close = vi.fn();
    const funnel = createRef<HTMLButtonElement>();
    render(
      <>
        <FilterFunnel id="c" column="Entity" active={false} open onToggle={() => undefined} funnelRef={funnel} />
        <TextFilterPopover column="Entity" text="" chrome={chrome({ funnel, onClose: close })} onText={() => undefined} onClear={() => undefined} />
      </>,
    );
    const field = screen.getByRole('textbox', { name: 'Contains' });
    fireEvent.keyDown(field, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(funnel.current);
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(close).toHaveBeenCalledOnce();
  });

  it('is dismissed by a press outside it, but not by a press inside it or on its funnel', () => {
    const dismiss = vi.fn();
    const funnel = createRef<HTMLButtonElement>();
    render(
      <>
        <button type="button">elsewhere</button>
        <FilterFunnel id="c" column="Entity" active={false} open onToggle={() => undefined} funnelRef={funnel} />
        <TextFilterPopover column="Entity" text="" chrome={chrome({ funnel, onDismiss: dismiss })} onText={() => undefined} onClear={() => undefined} />
      </>,
    );
    fireEvent.pointerDown(screen.getByRole('textbox', { name: 'Contains' }));
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Filter Entity' }));
    expect(dismiss).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'elsewhere' }));
    expect(dismiss).toHaveBeenCalledOnce();
  });
});

describe('a range that does not read', () => {
  it('says nothing while the field is being typed, then names the problem once the field is left', () => {
    render(<NumberFilterPopover column="balance" unit={undefined} low="1k" high="" chrome={chrome()} onLow={() => undefined} onHigh={() => undefined} onClear={() => undefined} />);
    expect(screen.queryByRole('alert')).toBeNull();
    const minimum = screen.getByRole('textbox', { name: 'Minimum' });
    fireEvent.blur(minimum);
    expect(screen.getByRole('alert').textContent).toBe('Minimum is not a number. This filter is not applied.');
    expect(minimum.getAttribute('aria-invalid')).toBe('true');
  });

  it('marks the field just left when the bounds cross, on Enter', () => {
    render(<NumberFilterPopover column="balance" unit={undefined} low="5,000" high="1,000" chrome={chrome()} onLow={() => undefined} onHigh={() => undefined} onClear={() => undefined} />);
    const maximum = screen.getByRole('textbox', { name: 'Maximum' });
    fireEvent.keyDown(maximum, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toBe('Minimum is above Maximum. This filter is not applied.');
    expect(maximum.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('textbox', { name: 'Minimum' }).hasAttribute('aria-invalid')).toBe(false);
  });

  it('says how to write a date, and the problem goes as soon as the value reads', () => {
    const { rerender } = render(<DateFilterPopover column="Last observed (UTC)" low="28 Oktober" high="" note="Times are UTC." chrome={chrome()} onLow={() => undefined} onHigh={() => undefined} onClear={() => undefined} />);
    fireEvent.blur(screen.getByRole('textbox', { name: 'From' }));
    expect(screen.getByRole('alert').textContent).toBe('From is not a date. Write it like 28 Oct 2026 00:00. This filter is not applied.');
    rerender(<DateFilterPopover column="Last observed (UTC)" low="28 Oct 2026" high="" note="Times are UTC." chrome={chrome()} onLow={() => undefined} onHigh={() => undefined} onClear={() => undefined} />);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('waits again for the field to be left once the value has read, so later typing is not interrupted', () => {
    const popover = (low: string) => <NumberFilterPopover column="balance" unit={undefined} low={low} high="" chrome={chrome()} onLow={() => undefined} onHigh={() => undefined} onClear={() => undefined} />;
    const { rerender } = render(popover('x'));
    fireEvent.blur(screen.getByRole('textbox', { name: 'Minimum' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    rerender(popover('12'));
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(popover('12x'));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Minimum' }), { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toBe('Minimum is not a number. This filter is not applied.');
  });
});

describe('a values list', () => {
  it('sets "empty" and "not mapped" after a divider, and no divider when only blanks are listed', () => {
    const { container, unmount } = render(
      <ValuesFilterPopover column="Type" entries={[{ choice: { value: 'Kind one' }, count: 1 }, { choice: { blank: 'empty' }, count: 1 }]} chosen={[]} chrome={chrome()} onChosen={() => undefined} onClear={() => undefined} />,
    );
    // each item stands in its place in the list, which draws only those in view
    const items = [...container.querySelectorAll<HTMLElement>('.table-filter-list > li')].sort((left, right) => parseFloat(left.style.top) - parseFloat(right.style.top)).map((item) => [item.className, item.style.top]);
    expect(items).toEqual([
      ['table-filter-value', '0px'],
      ['table-filter-divider', '30px'],
      ['table-filter-value', '35px'],
    ]);
    unmount();
    const only = render(<ValuesFilterPopover column="Type" entries={[{ choice: { blank: 'empty' }, count: 1 }]} chosen={[]} chrome={chrome()} onChosen={() => undefined} onClear={() => undefined} />);
    expect(only.container.querySelector('.table-filter-divider')).toBeNull();
  });

  it('offers every one of 5,000 values, draws only those in view, and walks each choice by Tab, also those not drawn yet', () => {
    const entries = Array.from({ length: 5000 }, (_, at) => ({ choice: { value: `Value ${String(at).padStart(4, '0')}` }, count: 1 }));
    const { container } = render(<ValuesFilterPopover column="Type" entries={entries} chosen={[]} chrome={chrome()} onChosen={() => undefined} onClear={() => undefined} />);
    const list = container.querySelector<HTMLElement>('.table-filter-list');
    expect(list?.style.height).toBe(`${5000 * 30 - 4}px`);
    const drawn = container.querySelectorAll('.table-filter-value');
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.length).toBeLessThan(40);
    const boxes = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('.table-filter-check')];
    let focused = boxes()[0];
    for (let step = 0; step < 30; step += 1) {
      fireEvent.keyDown(focused ?? document.body, { key: 'Tab' });
      focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    }
    expect(focused?.dataset.index).toBe('30');
    fireEvent.keyDown(focused ?? document.body, { key: 'Tab', shiftKey: true });
    expect(document.activeElement instanceof HTMLElement ? document.activeElement.dataset.index : undefined).toBe('29');
  });

  it('shows a cut value whole in a tip while its row is hovered, and no tip for a value that fits', () => {
    render(<ValuesFilterPopover column="property-a" entries={[{ choice: { value: 'Short' }, count: 1 }, { choice: { value: 'A value far too long for its row' }, count: 1 }]} chosen={[]} chrome={chrome()} onChosen={() => undefined} onClear={() => undefined} />);
    const long = screen.getByText('A value far too long for its row');
    Object.defineProperty(long, 'scrollWidth', { value: 300 });
    Object.defineProperty(long, 'clientWidth', { value: 150 });
    fireEvent.pointerEnter(screen.getByText('Short').closest('li') ?? document.body);
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.pointerEnter(long.closest('li') ?? document.body);
    expect(screen.getByRole('tooltip').textContent).toBe('A value far too long for its row');
  });
});

describe('a press outside on something that cannot take focus', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('puts focus back on the funnel once the press has left it on the page', () => {
    vi.useFakeTimers();
    const funnel = createRef<HTMLButtonElement>();
    render(
      <>
        <p>plain words</p>
        <FilterFunnel id="c" column="Entity" active={false} open onToggle={() => undefined} funnelRef={funnel} />
        <TextFilterPopover column="Entity" text="" chrome={chrome({ funnel })} onText={() => undefined} onClear={() => undefined} />
      </>,
    );
    fireEvent.pointerDown(screen.getByText('plain words'));
    const pressed = document.activeElement;
    if (pressed instanceof HTMLElement) pressed.blur();
    vi.runAllTimers();
    expect(document.activeElement).toBe(funnel.current);
  });
});
