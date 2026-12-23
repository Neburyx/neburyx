import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import type { MeResponse } from '@neburyx/contracts';
import { registerExport } from '../exports/register-export.js';
import { INVESTIGATION_A, investigationOf, knowing, nodeOf } from '../investigations/test-data.js';
import { me, renderApp, source } from '../test-utils.js';
import { createClientState } from '../state/client-state.js';
import { registerBuiltInSlots } from '../workspace/built-in-slots.js';
import { createSlotRegistry } from '../workspace/slots.js';
import { ARCHIVED_HEADLINE, CLOSED_HEADLINE, DELETE, REMOVED_DELETE_SENTENCE, REMOVED_HEADLINE } from './copy.js';
import { registerInvestigationMenu } from './register-menu.js';

const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1'), node: nodeOf('source-a', 'kind-a', 'A-1') };
const VIEWER: MeResponse['capabilities'] = ['explore'];
const INVESTIGATOR: MeResponse['capabilities'] = ['explore', 'save', 'export', 'ai'];

async function workspace(capabilities: MeResponse['capabilities'], changes: Partial<typeof A.investigation> = {}) {
  const { client } = knowing([{ ...A, investigation: { ...A.investigation, ...changes } }], {
    getMe: async () => ({ ok: true, value: me({ capabilities }) }),
    getSources: async () => ({ ok: true, value: { items: [source('source-a')], nextCursor: null } }),
  });
  const slots = createSlotRegistry();
  registerBuiltInSlots(slots);
  registerExport(slots, client);
  registerInvestigationMenu(slots, client);
  const view = renderApp(`/explore/${INVESTIGATION_A}`, client, createClientState(), slots);
  await screen.findByRole('heading', { level: 1, name: A.investigation.title });
  const user = userEvent.setup();
  return { view, user };
}

const button = (name: string) => screen.getByRole('button', { name });
const menuRows = () => within(screen.getByRole('menu')).getAllByRole('menuitem');

describe('the workspace of a person who can save nothing', () => {
  it('disables Save and Views, with no shortcut that saves', async () => {
    await workspace(VIEWER);
    expect(button('Save')).toHaveProperty('disabled', true);
    expect(button('Save').getAttribute('title')).toBeNull();
    expect(screen.getByRole('button', { name: /^Views/ })).toHaveProperty('disabled', true);
    fireEvent.keyDown(document.body, { key: 's', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: 's', metaKey: true });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lets Export be focused, says why it does nothing, and does nothing by mouse or keyboard', async () => {
    const { user } = await workspace(VIEWER);
    const exporting = button('Export');
    expect(exporting.getAttribute('aria-disabled')).toBe('true');
    expect(exporting).toHaveProperty('disabled', false);
    const tip = screen.getByRole('tooltip');
    expect(exporting.getAttribute('aria-describedby')).toBe(tip.id);
    expect(tip.textContent).toBe('Your role cannot export. Viewers can explore, but cannot export.');
    exporting.focus();
    expect(document.activeElement).toBe(exporting);
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    await user.click(exporting);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('puts the tip away on Escape until the button is left', async () => {
    const { user } = await workspace(VIEWER);
    button('Export').focus();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('tooltip').parentElement?.hasAttribute('data-dismissed')).toBe(true);
    await user.tab();
    expect(screen.getByRole('tooltip').parentElement?.hasAttribute('data-dismissed')).toBe(false);
  });

  it('disables Rename, Close, Archive and Delete', async () => {
    const { user } = await workspace(VIEWER);
    await user.click(button('Investigation menu'));
    expect(menuRows().map((row) => [row.textContent, row.getAttribute('aria-disabled')])).toEqual([
      ['Rename', 'true'],
      ['Close', 'true'],
      ['Archive', 'true'],
      ['Delete', 'true'],
    ]);
    for (const row of menuRows()) await user.click(row);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('draws the chip of the Viewer state in the accent colors, and the chip of a closed investigation as before', async () => {
    await workspace(VIEWER);
    await screen.findByText('Your changes are not saved.');
    expect(document.querySelector('.status-banner-chip')?.classList.contains('status-banner-chip--accent')).toBe(true);
    cleanup();
    await workspace(INVESTIGATOR, { status: 'closed' });
    await screen.findByText(CLOSED_HEADLINE);
    expect(document.querySelector('.status-banner-chip')?.classList.contains('status-banner-chip--accent')).toBe(false);
  });

  it.each(['closed', 'archived'] as const)('keeps its own banner on a %s investigation and offers no Reopen', async (status) => {
    const { user } = await workspace(VIEWER, { status });
    expect(await screen.findByText('Your changes are not saved.')).toBeDefined();
    expect(screen.queryByRole('button', { name: /^Reopen/ })).toBeNull();
    await user.click(button('Investigation menu'));
    expect(menuRows().every((row) => row.getAttribute('aria-disabled') === 'true')).toBe(true);
  });

  it('puts the banner of a removed source first, with no Delete and no sentence that offers it', async () => {
    await workspace(VIEWER, { sourceState: 'removed' });
    expect(await screen.findByText(REMOVED_HEADLINE)).toBeDefined();
    expect(screen.queryByText('Your changes are not saved.')).toBeNull();
    expect(screen.queryByRole('button', { name: DELETE })).toBeNull();
    expect(document.body.textContent).not.toContain(REMOVED_DELETE_SENTENCE);
  });

  it.each(['closed', 'archived'] as const)('leaves the banner of a %s investigation as it was for a person who can save', async (status) => {
    await workspace(INVESTIGATOR, { status });
    expect(await screen.findByText(status === 'closed' ? CLOSED_HEADLINE : ARCHIVED_HEADLINE)).toBeDefined();
    expect(screen.queryByText('Your changes are not saved.')).toBeNull();
  });

  it('leaves every one of them as it was for a person who can save and export', async () => {
    const { user } = await workspace(INVESTIGATOR);
    expect(button('Save')).toHaveProperty('disabled', false);
    expect(screen.getByRole('button', { name: /^Views/ })).toHaveProperty('disabled', false);
    expect(button('Export').getAttribute('aria-disabled')).toBeNull();
    expect(button('Export')).toHaveProperty('disabled', false);
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.click(button('Investigation menu'));
    expect(menuRows().every((row) => row.getAttribute('aria-disabled') === null)).toBe(true);
  });
});
