import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ListedPattern, MeResponse, PatternListResponse } from '@neburyx/contracts';
import type { ApiResult } from '../../api/client.js';
import { me } from '../../test-utils.js';
import { listed, listOf, openPatterns, patternsWorkspace, settle, type KitOptions, type PatternsKit } from '../patterns-kit.js';

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

const principal = { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Synthetic Person' };
const viewer = me({ capabilities: ['explore'], identityMode: 'user_based', principal: { ...principal, role: 'viewer' } });
const investigator = me({ capabilities: ['explore', 'save', 'export', 'ai'], identityMode: 'user_based', principal: { ...principal, role: 'investigator' } });
const page = (items: readonly ListedPattern[]): ApiResult<PatternListResponse> => ({ ok: true, value: { items: [...items], nextCursor: null } });
const theirs = listed({ id: '0192f000-0000-7000-8000-000000000002', name: 'Beta', ownedByYou: false, visibility: 'shared', owner: { name: 'Pat' } });
const kept = listed({ id: '0192f000-0000-7000-8000-000000000001', name: 'Alpha' });
const keptShared = listed({ id: '0192f000-0000-7000-8000-000000000003', name: 'Gamma', visibility: 'shared' });
const broken = listed({ id: '0192f000-0000-7000-8000-000000000004', name: 'Retired', ownedByYou: false, visibility: 'shared', owner: { name: 'Pat' }, availability: { status: 'unavailable', reasons: [{ code: 'unknown-entity-type', path: ['steps', 0, 'arrivesAt'] }] } });
const FAN_OUT = { id: 'fan-out', name: 'Fan out', description: 'One account sends to many.', definition: { anchorType: 'kind-a', steps: [{ relationshipTypes: ['r-1'], direction: 'out' as const, arrivesAt: 'kind-b' }] } };

const open = async (items: readonly ListedPattern[], person: MeResponse = viewer, options: KitOptions = {}): Promise<PatternsKit> => {
  const kit = await patternsWorkspace({ me: person, patterns: { listPatterns: async () => page(items) }, ...options });
  await openPatterns();
  await settle();
  return kit;
};
const menuOf = async (name: string): Promise<HTMLElement> => {
  await userEvent.click(screen.getByRole('button', { name: `More: ${name}` }));
  return screen.getByRole('menu');
};
const names = (menu: HTMLElement): string[] => within(menu).getAllByRole('menuitem').map((item) => item.textContent ?? '');
const writes = (kit: PatternsKit) => kit.patternCalls.filter((call) => call.method !== 'listPatterns');
const headings = (): string[] => screen.getAllByRole('heading', { level: 3 }).map((entry) => entry.textContent ?? '');
const NOTE = 'Your role is Viewer. Viewers can run patterns, but cannot:';

describe('the panel for a person who may only run patterns', () => {
  it('holds Run, a greyed Copy, the note and greyed Change, Rename and Delete for another person’s shared pattern', async () => {
    await open([theirs]);
    const menu = await menuOf('Beta');
    expect(names(menu)).toEqual(['Run', 'Copy · not for Viewers', 'Changenot for Viewers', 'Renamenot for Viewers', 'Deletenot for Viewers']);
    expect(within(menu).getByText(NOTE)).toBeTruthy();
    expect(within(menu).getAllByRole('menuitem').map((item) => item.getAttribute('aria-disabled'))).toEqual([null, 'true', 'true', 'true', 'true']);
    expect(within(menu).getByRole('menuitem', { name: 'Delete, not for Viewers' })).toBeTruthy();
  });

  it('greys Share, or Unshare for a shared one, on the person’s own patterns too', async () => {
    await open([kept, keptShared]);
    expect(names(await menuOf('Alpha'))).toEqual(['Run', 'Copy · not for Viewers', 'Changenot for Viewers', 'Renamenot for Viewers', 'Sharenot for Viewers', 'Deletenot for Viewers']);
    await userEvent.keyboard('{Escape}');
    expect(names(await menuOf('Gamma'))).toEqual(['Run', 'Copy · not for Viewers', 'Changenot for Viewers', 'Renamenot for Viewers', 'Unsharenot for Viewers', 'Deletenot for Viewers']);
  });

  it('does nothing when a greyed item is clicked or pressed, and reaches each with the arrow keys', async () => {
    const kit = await open([theirs, kept]);
    const menu = await menuOf('Alpha');
    const items = within(menu).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    for (const item of items.slice(1)) {
      await userEvent.keyboard('{ArrowDown}');
      expect(document.activeElement).toBe(item);
      await userEvent.keyboard('{Enter} ');
      await userEvent.click(item);
    }
    await settle();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(writes(kit)).toEqual([]);
  });

  it('keeps the reason and the disabled Run of a pattern that cannot run, and offers no way to change or copy it', async () => {
    await open([broken]);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Run Retired' }).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /Copy and change/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Change pattern/ })).toBeNull();
    expect(screen.queryByText('A pattern shared by someone else can be copied first.')).toBeNull();
    expect(names(await menuOf('Retired'))[0]).toBe('Copy · not for Viewers');
  });

  it.each([
    ['another person’s', broken, 'Retired'],
    ['their own', listed({ id: '0192f000-0000-7000-8000-000000000005', name: 'Old', availability: { status: 'unavailable', reasons: [{ code: 'unknown-entity-type' }] } }), 'Old'],
  ] as const)('takes the focus into the menu of an unavailable pattern of %s, whose items all do nothing', async (_name, item, name) => {
    await open([item]);
    const trigger = screen.getByRole('button', { name: `More: ${name}` });
    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(items[1]);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('has no New pattern, no empty section of the person’s own and no line about copying, and greys Copy on a built-in pattern', async () => {
    await open([theirs], viewer, { list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN_OUT] } }) });
    expect(screen.queryByRole('button', { name: /New pattern/ })).toBeNull();
    expect(headings()).toEqual(['Built-in · 4', 'Shared on this source · 1']);
    expect(screen.queryByText(/can be run or copied/)).toBeNull();
    const menu = await menuOf('Fan out');
    expect(names(menu)).toEqual(['Run', 'Copy · not for Viewers']);
    await userEvent.keyboard('{ArrowDown}{Enter} ');
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Copy, not for Viewers' }));
    await settle();
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'New pattern' })).toBeNull();
  });

  it('shows the person’s own section when it holds a pattern, with no New pattern', async () => {
    await open([kept]);
    expect(headings()).toEqual(['Built-in · 3', 'My patterns · 1', 'Shared on this source · 0']);
    expect(screen.queryByRole('button', { name: /New pattern/ })).toBeNull();
  });

  it('leaves an Investigator the menus, the New pattern button and the line they had', async () => {
    await open([theirs], investigator);
    expect(names(await menuOf('Beta'))).toEqual(['Run', 'Copy', 'Changeowner only', 'Renameowner only', 'Deleteowner only']);
    expect(headings()).toEqual(['Built-in · 3', 'My patterns · 0', 'Shared on this source · 1']);
    expect(screen.getByText('Shared patterns can be run or copied. Only their owner can change or delete them.')).toBeTruthy();
    expect(screen.getByRole('button', { name: /New pattern/ })).toBeTruthy();
  });
});
