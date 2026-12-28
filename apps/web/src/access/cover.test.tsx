import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { KeptOut } from './cover.js';

const page = (out: boolean) => (
  <>
    <button type="button">Elsewhere</button>
    <KeptOut out={out}>
      <input aria-label="Typed" />
    </KeptOut>
  </>
);

describe('what is kept out of the document while covered', () => {
  it('comes back with what was typed and with the focus it had', () => {
    const view = render(page(false));
    const field = screen.getByRole('textbox') as HTMLInputElement;
    field.value = 'typed words';
    field.focus();
    view.rerender(page(true));
    expect(screen.queryByRole('textbox')).toBeNull();
    view.rerender(page(false));
    expect([field.value, document.activeElement === field]).toEqual(['typed words', true]);
  });

  it('leaves the focus where the person put it meanwhile', () => {
    const view = render(page(false));
    screen.getByRole('textbox').focus();
    view.rerender(page(true));
    screen.getByRole('button').focus();
    view.rerender(page(false));
    expect(document.activeElement).toBe(screen.getByRole('button'));
  });
});
