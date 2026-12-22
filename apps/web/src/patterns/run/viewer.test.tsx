import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { savedPatternSchema, type ListedPattern, type PatternListResponse } from '@neburyx/contracts';
import type { ApiResult } from '../../api/client.js';
import { me } from '../../test-utils.js';
import { definitionOk, failure, listed, listOf, okRun, openBuiltIn, openPatterns, patternsWorkspace, settle, type KitOptions, type PatternsKit } from '../patterns-kit.js';
import { previewed, previewedSaved, ran, runButton, runWorkspace } from './run-kit.js';

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const LINE = 'Viewers can run patterns but cannot edit or save them.';
const viewer = me({ capabilities: ['explore'], identityMode: 'user_based', principal: { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Synthetic Person', role: 'viewer' } });
const ID = '0192f000-0000-7000-8000-000000000001';
const page = (items: readonly ListedPattern[]): ApiResult<PatternListResponse> => ({ ok: true, value: { items: [...items], nextCursor: null } });
const shared = listed({ id: ID, name: 'Alpha', visibility: 'shared', ownedByYou: false, owner: { name: 'Pat' } });
const FAN_OUT = { id: 'fan-out', name: 'Fan out', description: 'One account sends to many.', definition: { anchorType: 'kind-a', steps: [{ relationshipTypes: ['r-1'], direction: 'out' as const, arrivesAt: 'kind-b' }] } };
const answering = { listPatterns: async () => page([shared]), runSavedPattern: async () => ({ ok: true as const, value: definitionOk(['acc-2']) }) };

const press = async (name: string | RegExp): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const off = (name: string): void => {
  const button = screen.getByRole('button', { name }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe(LINE);
};
const runShared = async (options: KitOptions = {}): Promise<PatternsKit> => {
  const kit = await patternsWorkspace({ patterns: answering, ...options });
  await openPatterns();
  await press('More: Alpha');
  await userEvent.click(screen.getByRole('menuitem', { name: 'Run' }));
  await settle();
  return kit;
};
const saves = (kit: PatternsKit) => kit.patternCalls.filter((call) => call.method === 'savePattern' || call.method === 'changePattern');

describe('what a Viewer is offered to keep', () => {
  it('shows Save… off with the reason on the result of a shared pattern', async () => {
    await runShared({ me: viewer });
    off('Save…');
    expect(screen.getAllByText(LINE)).toHaveLength(1);
    await press('Save…');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows Save… off with the reason on the result of a built-in definition', async () => {
    await patternsWorkspace({ me: viewer, list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN_OUT] } }) });
    await openPatterns();
    await press('More: Fan out');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Run' }));
    await settle();
    await userEvent.click(runButton());
    await settle();
    off('Save…');
  });

  it('shows Save… off with the reason under the result of a saved run of a built-in pattern, and nothing of the kind to an Investigator', async () => {
    const preset = listed({ id: ID, name: 'Devices week', kind: 'preset-run', presetId: 'shared-devices', templateId: 'shared-attribute', templateVersion: 1, params: {}, visibility: 'shared', ownedByYou: false, owner: { name: 'Pat' } });
    const answered = { listPatterns: async () => page([preset]), runSavedPattern: async () => ({ ok: true as const, value: okRun(['acc-2']) }) };
    for (const person of [viewer, me()]) {
      await patternsWorkspace({ me: person, patterns: answered });
      await openPatterns();
      await press('More: Devices week');
      await userEvent.click(screen.getByRole('menuitem', { name: 'Run' }));
      await settle();
      if (person === viewer) off('Save…');
      else expect(screen.queryByRole('button', { name: 'Save…' })).toBeNull();
      cleanup();
      document.body.replaceChildren();
    }
  });

  it('gives the form of a built-in pattern no Save pattern link', async () => {
    await patternsWorkspace({ me: viewer });
    await openBuiltIn();
    expect(screen.getByRole('button', { name: 'Run pattern' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save pattern' })).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it('shows Save pattern… off with the reason on the preview of a draft', async () => {
    await runWorkspace({ me: viewer });
    await previewed();
    off('Save pattern…');
  });

  it('leaves the result of an Investigator as it was', async () => {
    await runShared({ me: me({ capabilities: ['explore', 'save', 'export', 'ai'] }) });
    expect(screen.getByRole('button', { name: 'Edit pattern' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save…' })).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
  });
});

describe('a save refused because the person’s role changed', () => {
  const refused = async () => ({ ok: false as const, failure: failure('ACCESS_DENIED', { reason: 'pattern-not-allowed' }) });
  const reads = (kit: PatternsKit) => kit.patternCalls.filter((call) => call.method === 'listPatterns').length;
  const dialog = () => within(screen.getByRole('dialog'));

  it('says why in the dialog of a new pattern, turns Save off, reads the list again and never says it was saved', async () => {
    const kit = await runWorkspace({ patterns: { savePattern: refused } });
    await ran();
    await press('Save…');
    const before = reads(kit);
    await userEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await settle();
    expect(dialog().getByRole('alert').textContent).toBe(LINE);
    expect((dialog().getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect(reads(kit)).toBe(before + 1);
    expect(screen.queryByText('Pattern saved.')).toBeNull();
    expect(saves(kit)).toHaveLength(1);
  });

  const changing = async (visibility: 'private' | 'shared'): Promise<PatternsKit> => {
    const mine = listed({ id: ID, name: 'Alpha', visibility });
    const kit = await patternsWorkspace({ patterns: { listPatterns: async () => page([mine]), changePattern: refused, savePattern: refused } });
    await openPatterns();
    await press('More: Alpha');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change' }));
    await settle();
    await vi.advanceTimersByTimeAsync(400);
    await press(/^Preview/);
    return kit;
  };

  it.each([
    ['a private pattern', 'private', []],
    ['a shared pattern, with Save for everyone', 'shared', ['Save for everyone']],
    ['a shared pattern, with Save as a copy', 'shared', ['Save as a copy']],
  ] as const)('says why for %s, offers no way of saving, and reads the list again', async (_name, visibility, then) => {
    const kit = await changing(visibility);
    const before = reads(kit);
    await press('Save changes…');
    for (const name of then) await press(name);
    expect(dialog().getByRole('alert').textContent).toBe(LINE);
    expect(dialog().queryByRole('button', { name: 'Save as a copy' })).toBeNull();
    expect(dialog().queryByRole('button', { name: 'Save for everyone' })).toBeNull();
    expect(reads(kit)).toBe(before + 1);
    expect(screen.queryByText('Pattern saved.')).toBeNull();
    expect(saves(kit)).toHaveLength(1);
  });

  it('says why for Save as new, turns Save off and reads the list again', async () => {
    const kit = await changing('private');
    await press('Save as new…');
    const before = reads(kit);
    await userEvent.clear(dialog().getByLabelText('Name'));
    await userEvent.type(dialog().getByLabelText('Name'), 'Beta');
    await userEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await settle();
    expect(dialog().getByRole('alert').textContent).toBe(LINE);
    expect((dialog().getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    expect(reads(kit)).toBe(before + 1);
    expect(screen.queryByText('Pattern saved.')).toBeNull();
  });

  it('says why for Copy and change and reads the list again', async () => {
    const kit = await patternsWorkspace({ patterns: { listPatterns: async () => page([listed({ id: ID, name: 'Alpha', visibility: 'shared', ownedByYou: false, owner: { name: 'Pat' }, availability: { status: 'unavailable', reasons: [{ code: 'unknown-entity-type' }] } })]), copyPattern: refused } });
    await openPatterns();
    const before = reads(kit);
    await press('Copy and change');
    expect(kit.patternCalls.filter((call) => call.method === 'copyPattern')).toHaveLength(1);
    expect(screen.getByText(LINE)).toBeTruthy();
    expect(reads(kit)).toBe(before + 1);
    expect(screen.queryByRole('region', { name: /^Change pattern/ })).toBeNull();
  });

  it('still reports a new pattern as saved when only its sharing is refused', async () => {
    const stored = savedPatternSchema.parse({ id: ID, sourceId: 'a', name: 'Mine', askForStartingEntity: true, anchor: null, visibility: 'private', lastRunAt: null, createdAt: '2026-11-12T10:00:00.000Z', updatedAt: '2026-11-12T10:00:00.000Z', version: 1, kind: 'definition', definition: {} });
    await runWorkspace({ patterns: { savePattern: async () => ({ ok: true, value: stored }), changePattern: refused } });
    await ran();
    await press('Save…');
    await userEvent.click(dialog().getByRole('radio', { name: 'Everyone on this source' }));
    await userEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await settle();
    expect(screen.getByText(`Pattern saved, but not shared. ${LINE}`)).toBeTruthy();
  });
});
