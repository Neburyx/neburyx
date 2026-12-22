import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ListedPattern, MeResponse } from '@neburyx/contracts';
import { me } from '../../test-utils.js';
import { failure } from '../patterns-kit.js';
import { libraryPage, listed, page, settle, tab, tableRows, withDefinition, type LibraryOptions } from './library-kit.js';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const principal = { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Synthetic Person' };
const viewer = me({ capabilities: ['explore'], identityMode: 'user_based', principal: { ...principal, role: 'viewer' } });
const kept = listed({ id: '0192f000-0000-7000-8000-000000000001', name: 'Alpha' });
const theirs = listed({ id: '0192f000-0000-7000-8000-000000000003', name: 'Beta', ownedByYou: false, visibility: 'shared', owner: { name: 'Pat' } });
const keptShared = listed({ id: '0192f000-0000-7000-8000-000000000005', name: 'Gamma', visibility: 'shared' });
const DESCRIPTION = 'Approved ways to explore. Viewers can run patterns; saving, editing and sharing are for other roles.';

const open = (patterns: LibraryOptions['patterns'], person: MeResponse = viewer, options: LibraryOptions = {}) => libraryPage({ me: person, patterns, ...options });
const listing = (items: readonly ListedPattern[], nextCursor: string | null = null) => ({ listPatterns: async () => page(items, nextCursor) });
const tabNames = (): string[] => screen.getAllByRole('tab').map((entry) => entry.textContent ?? '');
const menuOf = async (name: string): Promise<HTMLElement> => {
  await userEvent.click(screen.getByRole('button', { name: `More: ${name}` }));
  return screen.getByRole('menu');
};
const names = (menu: HTMLElement): string[] => within(menu).getAllByRole('menuitem').map((item) => item.textContent ?? '');

describe('the patterns library for a person who may only run patterns', () => {
  it('says what Viewers may do, selects Shared with me with no tab of the person’s own when they have none, and keeps only the footnote about what is stored', async () => {
    await open(listing([theirs]));
    expect(screen.getByText(DESCRIPTION)).toBeTruthy();
    expect(tabNames()).toEqual(['Shared with me · 1', 'Built-in · 3']);
    expect(tab(/^Shared with me/).getAttribute('aria-selected')).toBe('true');
    expect(tableRows()[0]).toContain('Shared by Pat');
    expect(screen.queryByText(/can be run or copied/)).toBeNull();
    expect(screen.getByText('A saved pattern stores the pattern and its parameters, never query text. Running it applies your own access and limits.')).toBeTruthy();
  });

  it('holds Run, the note and greyed Edit, Share and Delete in the menu of a shared pattern, and does nothing for any of them', async () => {
    const { calls } = await open(listing([theirs]));
    const menu = await menuOf('Beta');
    expect(names(menu)).toEqual(['Run', 'Editnot for Viewers', 'Sharenot for Viewers', 'Deletenot for Viewers']);
    expect(within(menu).getByText('Your role is Viewer. Viewers can run patterns, but cannot:')).toBeTruthy();
    for (const item of within(menu).getAllByRole('menuitem').slice(1)) {
      expect(item.getAttribute('aria-disabled')).toBe('true');
      await userEvent.click(item);
    }
    await userEvent.keyboard('{ArrowUp}{Enter}');
    await settle();
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls.map((call) => call.method).filter((method) => method !== 'listPatterns')).toEqual([]);
  });

  it('keeps the tab of the person’s own while it holds a pattern, with Shared with me first, and greys Unshare for a shared one', async () => {
    await open(listing([kept, keptShared, theirs]));
    expect(tabNames()).toEqual(['My patterns · 2', 'Shared with me · 1', 'Built-in · 3']);
    expect(tab(/^Shared with me/).getAttribute('aria-selected')).toBe('true');
    await userEvent.click(tab(/^My patterns/));
    expect(names(await menuOf('Gamma'))).toEqual(['Run', 'Editnot for Viewers', 'Unsharenot for Viewers', 'Deletenot for Viewers']);
    await userEvent.keyboard('{Escape}');
    expect(names(await menuOf('Alpha'))).toEqual(['Run', 'Editnot for Viewers', 'Sharenot for Viewers', 'Deletenot for Viewers']);
  });

  it('keeps the tab while the list is partly read or has failed, and moves the arrow, Home and End keys over the tabs that are there', async () => {
    await open(listing([theirs], 'more'));
    expect(tabNames()).toEqual(['My patterns · ≥ 0 · lower bound', 'Shared with me · ≥ 1 · lower bound', 'Built-in · 3']);
    cleanup();
    await open({ listPatterns: async () => ({ ok: false, failure: failure('NETWORK_UNAVAILABLE') }) });
    expect(tabNames()).toEqual(['My patterns', 'Shared with me', 'Built-in · 3']);
    cleanup();
    await open(listing([theirs]));
    tab(/^Shared with me/).focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(tab(/^Built-in/));
    await userEvent.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(tab(/^Shared with me/));
    await userEvent.keyboard('{End}{Home}');
    expect(document.activeElement).toBe(tab(/^Shared with me/));
  });

  it.each([
    ['holds none of the person’s own', [] as readonly ListedPattern[], ['Shared with me · 2', 'Built-in · 3'], 'Shared with me'],
    ['holds one of them', [kept], ['My patterns · 1', 'Shared with me · 2', 'Built-in · 3'], 'My patterns'],
  ])('keeps the focus on a tab when the last page, read while the tab of the person’s own is chosen, %s', async (_name, last, tabs, chosen) => {
    let lists = 0;
    const more = listed({ id: '0192f000-0000-7000-8000-000000000006', name: 'Delta', ownedByYou: false, visibility: 'shared', owner: { name: 'Pat' } });
    await open({ listPatterns: async () => (++lists === 1 ? page([theirs], 'more') : page([more, ...last])) });
    await userEvent.click(tab(/^My patterns/));
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await settle();
    expect(tabNames()).toEqual(tabs);
    expect(tab(new RegExp(`^${chosen}`)).getAttribute('aria-selected')).toBe('true');
    if (last.length === 0) expect(document.activeElement).toBe(tab(/^Shared with me/));
  });

  it('does not invite a Viewer to save a pattern where their tab is empty', async () => {
    await open(listing([theirs], 'more'));
    await userEvent.click(tab(/^My patterns/));
    expect(screen.queryByText(/Save a run/)).toBeNull();
  });

  it('keeps the tab of the person’s own when the list, read again after a refused copy, cannot be read', async () => {
    let reads = 0;
    let lists = 0;
    const investigator = me({ capabilities: ['explore', 'save', 'export', 'ai'], identityMode: 'user_based', principal: { ...principal, role: 'investigator' } });
    await libraryPage({
      getMe: async () => ({ ok: true, value: ++reads === 1 ? investigator : viewer }),
      patterns: {
        listPatterns: async () => (++lists === 1 ? page([theirs]) : { ok: false, failure: failure('NETWORK_UNAVAILABLE') }),
        copyPattern: async () => ({ ok: false, failure: failure('ACCESS_DENIED', { reason: 'pattern-not-allowed' }) }),
      },
    });
    await userEvent.click(tab(/^Shared with me/));
    await userEvent.click(within(await menuOf('Beta')).getByRole('menuitem', { name: 'Copy' }));
    await settle();
    expect(screen.getByText(DESCRIPTION)).toBeTruthy();
    expect(tabNames()).toEqual(['My patterns · 0', 'Shared with me · 1', 'Built-in · 3']);
    expect(names(await menuOf('Beta'))).toEqual(['Run', 'Editnot for Viewers', 'Sharenot for Viewers', 'Deletenot for Viewers']);
  });

  it('offers no way to keep or change a pattern while who the person is has not been read', async () => {
    await libraryPage({ getMe: () => new Promise<never>(() => undefined), patterns: listing([theirs]) });
    await userEvent.click(tab(/^Shared with me/));
    expect(names(await menuOf('Beta'))).toEqual(['Run']);
    expect(screen.queryByText(DESCRIPTION)).toBeNull();
  });

  it('greys Copy on a built-in definition and hands nothing to the panel for it', async () => {
    const { state } = await open(listing([]), viewer, { templates: async () => ({ ok: true, value: withDefinition() }) });
    await userEvent.click(tab(/^Built-in/));
    const menu = await menuOf('Fan-out');
    expect(names(menu)).toEqual(['Run', 'Copy · not for Viewers']);
    await userEvent.keyboard('{ArrowDown}{Enter} ');
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Copy, not for Viewers' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(state.presentation.view.getState().patternsBuiltIn).toBeUndefined();
  });

  it('leaves an Investigator the page as it was', async () => {
    await open(listing([theirs]), me({ capabilities: ['explore', 'save', 'export', 'ai'], identityMode: 'user_based', principal: { ...principal, role: 'investigator' } }));
    expect(tabNames()).toEqual(['My patterns · 0', 'Shared with me · 1', 'Built-in · 3']);
    expect(tab(/^My patterns/).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText(DESCRIPTION)).toBeNull();
    await userEvent.click(tab(/^Shared with me/));
    expect(names(await menuOf('Beta'))).toEqual(['Run', 'Copy', 'Changeowner only', 'Renameowner only', 'Deleteowner only']);
  });
});
