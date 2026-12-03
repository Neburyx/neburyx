import { afterEach, describe, expect, it } from 'vitest';
import { settle } from '../patterns-kit.js';
import { builderWorkspace, cleanup, openBuilder, screen, startSelect, userEvent } from './builder-kit.js';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe('the headers of the panel shell', () => {
  it('draws no line about the source in the list, and in the editor says the pattern is a draft that is not saved', async () => {
    await builderWorkspace();
    expect(screen.getByRole('heading', { level: 2, name: 'Patterns' })).toBeTruthy();
    expect(screen.queryByText(/^Source: .+ · read-only$/)).toBeNull();
    await openBuilder();
    expect(screen.getByRole('heading', { level: 2, name: 'New pattern' })).toBeTruthy();
    expect(screen.getByText('Draft · not saved')).toBeTruthy();
    // the header's source line, in parts that a narrow header lets go of, is not the panel's
    expect(screen.queryByText(/read-only$/, { ignore: 'script, style, .header-source *' })).toBeNull();
  });

  it('closes the editor at once on Cancel while nothing is built', async () => {
    await builderWorkspace();
    await openBuilder();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Patterns' })).toBeTruthy();
  });
});
