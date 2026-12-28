import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { savedPatternSchema, type ListedPattern, type MeResponse, type PatternListResponse, type SavedPattern } from '@neburyx/contracts';
import type { ApiResult } from '../../api/client.js';
import { me } from '../../test-utils.js';
import { PREVIEW, definitionHeavy, definitionOk, failure, listed, listOf, okRun, openBuiltIn, openPatterns, patternsWorkspace, settle, type KitOptions, type PatternsKit } from '../patterns-kit.js';
import { ran, runButton, runWorkspace } from './run-kit.js';

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const LINE = 'Viewers can run patterns but cannot edit or save them.';
// the source the kit shows, with the two tags a signed-in person's record gives a granted source
const GRANTED = [{ sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true, allowanceTag: 'allowance-of-a', sourceTag: 'identity-of-a' }];
const viewer = me({ capabilities: ['explore'], identityMode: 'user_based', sources: GRANTED, principal: { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Synthetic Person', role: 'viewer' } });
const ID = '0192f000-0000-7000-8000-000000000001';
const page = (items: readonly ListedPattern[]): ApiResult<PatternListResponse> => ({ ok: true, value: { items: [...items], nextCursor: null } });
const shared = listed({ id: ID, name: 'Alpha', visibility: 'shared', ownedByYou: false, owner: { name: 'Pat' } });
const FAN_OUT = { id: 'fan-out', name: 'Fan out', description: 'One account sends to many.', definition: { anchorType: 'kind-a', steps: [{ relationshipTypes: ['r-1'], direction: 'out' as const, arrivesAt: 'kind-b' }] } };
// a signed-in reply carries the tags of the access it was made under
const tagged = <T extends object>(answer: T): T => ({ ...answer, allowanceTag: 'allowance-of-a', sourceTag: 'identity-of-a' });
const preview = async () => ({ ok: true as const, value: tagged({ status: 'ok' as const, preview: PREVIEW }) });
const runDefinition = async () => ({ ok: true as const, value: tagged(definitionOk(['acc-2'])) });
const answering = { listPatterns: async () => page([shared]), runSavedPattern: async () => ({ ok: true as const, value: tagged(definitionOk(['acc-2'])) }) };

const press = async (name: string | RegExp): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name }));
  await settle();
};
const off = (name: string): void => {
  const button = screen.getByRole<HTMLButtonElement>('button', { name });
  expect(button.disabled).toBe(true);
  expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe(LINE);
};
const runShared = async (options: KitOptions = {}): Promise<PatternsKit> => {
  const kit = await patternsWorkspace({ patterns: answering, preview, ...options });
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
    await patternsWorkspace({ preview, runDefinition, me: viewer, list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN_OUT] } }) });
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
    const answered = { listPatterns: async () => page([preset]), runSavedPattern: async () => ({ ok: true as const, value: tagged(okRun(['acc-2'])) }) };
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

  it('shows Save… off under the result of a built-in pattern run from its form', async () => {
    await patternsWorkspace({ preview, me: viewer, run: async () => ({ ok: true, value: tagged(okRun(['acc-2'])) }) });
    await openBuiltIn();
    await press('Run pattern');
    off('Save…');
    expect(screen.queryByRole('button', { name: 'Save pattern' })).toBeNull();
  });

  it('gives the form of a built-in pattern no Save pattern link', async () => {
    await patternsWorkspace({ me: viewer });
    await openBuiltIn();
    expect(screen.getByRole('button', { name: 'Run pattern' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save pattern' })).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it('leaves the result of an Investigator as it was', async () => {
    await runShared({ me: me({ capabilities: ['explore', 'save', 'export', 'ai'] }) });
    expect(screen.getByRole('button', { name: 'Edit pattern' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save…' })).toBeNull();
    expect(screen.queryByText(LINE)).toBeNull();
  });
});

const theirsUnavailable = listed({ id: ID, name: 'Alpha', visibility: 'shared', ownedByYou: false, owner: { name: 'Pat' }, availability: { status: 'unavailable', reasons: [{ code: 'unknown-entity-type' }] } });
const ownUnavailable = listed({ id: ID, name: 'Alpha', availability: { status: 'unavailable', reasons: [{ code: 'unknown-entity-type' }] } });

describe('the controls of a run screen that open the builder, for a Viewer', () => {
  const builder = () => screen.queryByRole('region', { name: /^(Change|New) pattern/ });

  it('are off with the reason on the preview, which still runs the pattern', async () => {
    const asks = listed({ id: ID, name: 'Alpha', visibility: 'shared', ownedByYou: false, owner: { name: 'Pat' }, askForStartingEntity: true, anchor: null });
    const kit = await runShared({ me: viewer, patterns: { ...answering, listPatterns: async () => page([asks]) } });
    off('Edit');
    await press('Edit');
    expect(builder()).toBeNull();
    await userEvent.click(runButton());
    await settle();
    expect(kit.patternCalls.filter((call) => call.method === 'runSavedPattern')).toHaveLength(1);
    off('Edit pattern');
  });

  it('are off with the reason on the result, where the matches can still be added to the graph', async () => {
    const kit = await runShared({ me: viewer, patterns: { ...answering, runSavedPattern: async () => ({ ok: true, value: tagged(definitionOk(['acc-9'])) }) } });
    off('Edit pattern');
    off('Save…');
    expect(screen.getAllByText(LINE)).toHaveLength(1);
    await press('Edit pattern');
    expect(builder()).toBeNull();
    const held = kit.state.investigation.getState().id;
    const before = kit.state.loadedGraph();
    expect(before.nodes.map((node) => node.ref.stableId)).not.toContain('acc-9');
    await press(/^Add (all|these|1)/);
    expect(kit.state.loadedGraph().nodes.map((node) => node.ref.stableId)).toContain('acc-9');
    expect(kit.state.loadedGraph().edges.length).toBe(before.edges.length + 1);
    expect(kit.state.investigation.getState().id).toBe(held);
    expect(saves(kit)).toEqual([]);
  });

  it('are off with the reason on the stop before a large run, which still continues and cancels', async () => {
    let calls = 0;
    const kit = await runShared({ me: viewer, patterns: { ...answering, runSavedPattern: async () => ({ ok: true as const, value: ++calls === 1 ? tagged(definitionHeavy()) : tagged(definitionOk(['acc-2'])) }) } });
    off('Refine filters');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
    await press(/^Continue with/);
    expect(kit.patternCalls.filter((call) => call.method === 'runSavedPattern')).toHaveLength(2);
    expect(screen.getByText(/^Matches/)).toBeTruthy();
  });

  it('goes back from the stop before a large run, and cancels a run on its way', async () => {
    let calls = 0;
    const kit = await runShared({ me: viewer, patterns: { ...answering, runSavedPattern: async () => (++calls === 1 ? { ok: true as const, value: tagged(definitionHeavy()) } : new Promise<never>(() => undefined)) } });
    await press('Cancel');
    expect(screen.getByRole('button', { name: 'Run pattern' })).toBeTruthy();
    await userEvent.click(runButton());
    await settle();
    await press('Cancel run');
    expect(screen.getByRole('button', { name: 'Run pattern' })).toBeTruthy();
    expect(kit.patternCalls.filter((call) => call.method === 'runSavedPattern')).toHaveLength(2);
  });

  it('are off with the reason on a built-in definition', async () => {
    await patternsWorkspace({ preview, runDefinition, me: viewer, list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN_OUT] } }) });
    await openPatterns();
    await press('More: Fan out');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Run' }));
    await settle();
    off('Copy to builder');
    await userEvent.click(runButton());
    await settle();
    off('Copy to builder');
  });

  it.each([
    ['their own pattern', ownUnavailable, 'Change pattern'],
    ['another person’s', theirsUnavailable, 'Copy and change'],
  ] as const)('are off with the reason on the screen of a pattern that stopped being runnable: %s', async (_name, item, control) => {
    let listedOnce = false;
    const fine = listed({ id: ID, name: 'Alpha', visibility: 'shared', ownedByYou: item.ownedByYou, owner: item.owner, askForStartingEntity: true, anchor: null });
    const kit = await runShared({
      me: viewer,
      patterns: {
        listPatterns: async () => {
          const items = listedOnce ? [item] : [fine];
          listedOnce = true;
          return page(items);
        },
        runSavedPattern: async () => ({ ok: true as const, value: { status: 'unavailable' as const, reasons: [{ code: 'unknown-entity-type' as const }] } }),
      },
    });
    await userEvent.click(runButton());
    await settle();
    off(control);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Run pattern' }).disabled).toBe(true);
    expect(screen.queryByText('A pattern shared by someone else can be copied first.')).toBeNull();
    expect(screen.queryByText('Change the pattern to fix it.')).toBeNull();
    await press(control);
    expect(builder()).toBeNull();
    expect(kit.patternCalls.filter((call) => call.method === 'copyPattern')).toEqual([]);
  });

  it.each([
    ['a change of a saved pattern', (kit: PatternsKit) => kit.state.presentation.setPatternsSaved({ id: ID, action: 'change' })],
    ['a copy of a built-in definition', (kit: PatternsKit) => kit.state.presentation.setPatternsBuiltIn({ id: 'fan-out', action: 'copy' })],
  ] as const)('open no builder when %s is handed to the panel', async (_name, hand) => {
    const kit = await patternsWorkspace({ preview, me: viewer, patterns: answering, list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN_OUT] } }) });
    await openPatterns();
    await act(async () => hand(kit));
    await settle();
    expect(builder()).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saves(kit)).toEqual([]);
    expect(screen.getByRole('button', { name: 'More: Alpha' })).toBeTruthy();
  });
});

describe('while who the person is has not been read', () => {
  it.each([
    ['is still being read', () => new Promise<never>(() => undefined)],
    ['could not be read', async () => ({ ok: false as const, failure: failure('NETWORK_UNAVAILABLE') })],
  ] as const)('offers no way to keep or change a pattern while it %s', async (_name, getMe) => {
    const mine = listed({ id: ID, name: 'Alpha' });
    // replies that name no access, as with no sign-in
    const untagged = async () => ({ ok: true as const, value: { status: 'ok' as const, preview: PREVIEW } });
    const run = async () => ({ ok: true as const, value: definitionOk(['acc-2']) });
    await patternsWorkspace({ preview: untagged, getMe, patterns: { listPatterns: async () => page([mine]), runSavedPattern: run }, list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN_OUT] } }) });
    await openPatterns();
    expect(screen.queryByRole('button', { name: /New pattern/ })).toBeNull();
    for (const [name, items] of [['Alpha', ['Run']], ['Fan out', ['Run']]] as const) {
      await press(`More: ${name}`);
      expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(items);
      await userEvent.keyboard('{Escape}');
    }
    await press('Run Alpha');
    expect(screen.queryByRole('button', { name: 'Save…' })).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Edit pattern' }).disabled).toBe(true);
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it('draws nothing of a reply that names an access', async () => {
    const mine = listed({ id: ID, name: 'Alpha' });
    await patternsWorkspace({ preview, getMe: () => new Promise<never>(() => undefined), patterns: { listPatterns: async () => page([mine]), runSavedPattern: answering.runSavedPattern } });
    await openPatterns();
    await press('More: Alpha');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Run' }));
    await settle();
    expect(screen.queryByRole('button', { name: 'Edit pattern' })).toBeNull();
    expect(screen.queryByText('acc-2')).toBeNull();
  });
});

describe('a save refused because the person’s role changed', () => {
  const refused = async () => ({ ok: false as const, failure: failure('ACCESS_DENIED', { reason: 'pattern-not-allowed' }) });
  const reads = (kit: PatternsKit) => kit.patternCalls.filter((call) => call.method === 'listPatterns').length;
  const dialog = () => within(screen.getByRole('dialog'));

  it('says why in the dialog of a new pattern, turns Save off, reads the list again and never says it was saved', async () => {
    const kit = await runWorkspace({ preview, patterns: { savePattern: refused } });
    await ran();
    await press('Save…');
    const before = reads(kit);
    await userEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await settle();
    expect(dialog().getByRole('alert').textContent).toBe(LINE);
    expect(dialog().getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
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
    expect(dialog().getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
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

  /** An Investigator at the first read of who they are, a Viewer at every one after. */
  const demoted = () => {
    let reads = 0;
    return async () => ({ ok: true as const, value: ++reads === 1 ? me({ capabilities: ['explore', 'save', 'export', 'ai'], identityMode: 'user_based', sources: GRANTED }) : viewer });
  };

  it('reads who the person is again, so that nothing offers the change that was refused', async () => {
    await runWorkspace({ preview, getMe: demoted(), patterns: { savePattern: refused }, runDefinition: async () => ({ ok: true, value: tagged(definitionOk([])) }) });
    await ran();
    await press('Save…');
    await userEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await settle();
    await userEvent.click(dialog().getByRole('button', { name: 'Cancel' }));
    await settle();
    off('Save…');
    off('Edit pattern');
    await press(/^Run from another/i);
    off('Save pattern…');
    off('Edit');
  });

  it('greys the menus and the New pattern button goes after a refused rename', async () => {
    const mine = listed({ id: ID, name: 'Alpha' });
    await patternsWorkspace({ getMe: demoted(), patterns: { listPatterns: async () => page([mine]), changePattern: refused } });
    await openPatterns();
    await press('More: Alpha');
    await userEvent.click(screen.getByRole('menuitem', { name: 'Rename' }));
    await userEvent.clear(dialog().getByLabelText('Name'));
    await userEvent.type(dialog().getByLabelText('Name'), 'Beta');
    await userEvent.click(dialog().getByRole('button', { name: 'Rename' }));
    await settle();
    expect(screen.queryByRole('button', { name: /New pattern/ })).toBeNull();
    await press('More: Alpha');
    expect(screen.getByRole('menuitem', { name: 'Rename, not for Viewers' })).toBeTruthy();
  });

  it.each([
    ['is still being read', () => new Promise<never>(() => undefined)],
    ['cannot be read', async () => ({ ok: false as const, failure: failure('NETWORK_UNAVAILABLE') })],
  ] as const)('offers no change after a refusal while who the person is, read again, %s', async (_name, again) => {
    let reads = 0;
    const investigator = me({ capabilities: ['explore', 'save', 'export', 'ai'], identityMode: 'user_based', sources: GRANTED });
    await runWorkspace({ preview, getMe: async () => (++reads === 1 ? { ok: true, value: investigator } : again()), patterns: { savePattern: refused }, runDefinition: async () => ({ ok: true, value: tagged(definitionOk([])) }) });
    await ran();
    await press('Save…');
    await userEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await settle();
    // a read still out leaves the dialog with its changes off; one that failed covers what came from the source
    const failed = _name === 'cannot be read';
    if (failed) expect(dialog().queryByRole('button', { name: 'Save' })).toBeNull();
    else expect(dialog().getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(true);
    await userEvent.click(dialog().getByRole('button', { name: failed ? 'Close' : 'Cancel' }));
    await settle();
    expect(reads).toBe(2);
    expect(screen.queryByRole('button', { name: 'Save…' })).toBeNull();
    const edit = screen.queryByRole<HTMLButtonElement>('button', { name: 'Edit pattern' });
    if (!failed) expect(edit?.disabled).toBe(true);
    else {
      expect(edit).toBeNull();
      expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    }
  });

  const copied = savedPatternSchema.parse({ id: ID, sourceId: 'a', name: 'Old (copy)', askForStartingEntity: true, anchor: null, visibility: 'private', lastRunAt: null, createdAt: '2026-11-12T10:00:00.000Z', updatedAt: '2026-11-12T10:00:00.000Z', version: 1, kind: 'definition', definition: {} });

  /** Who the person is at the first read, and no answer yet, or none at all, at every one after. */
  const unreread = (again: () => Promise<ApiResult<never>>): KitOptions['getMe'] => {
    let reads = 0;
    const investigator = me({ capabilities: ['explore', 'save', 'export', 'ai'], identityMode: 'user_based', sources: GRANTED });
    return async () => (++reads === 1 ? { ok: true, value: investigator } : again());
  };
  /** A read still out leaves the panel on screen; one that failed covers it, which has its own case. */
  const UNREAD = [['is still being read', () => new Promise<never>(() => undefined)]] as const;

  it('covers the panel and its menus when who the person is, read again after a refused copy, cannot be read', async () => {
    const { copy, refuseCopy } = await copying(unreread(async () => ({ ok: false as const, failure: failure('NETWORK_UNAVAILABLE') })));
    await copy();
    await press('More: Alpha');
    await refuseCopy();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Run Alpha' })).toBeNull();
    expect(screen.queryByRole('button', { name: /New pattern/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it.each(UNREAD)('keeps the builder shut for a copy that succeeds late while who the person is, read again, %s', async (_name, again) => {
    const { stale, copy, answer, refuseCopy } = await copying(unreread(again));
    await press('Copy and change');
    await copy();
    await refuseCopy();
    await answer(stale.id, { ok: true, value: copied });
    expect(screen.queryByRole('region', { name: /pattern$|^Change pattern/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Run Alpha' })).toBeTruthy();
  });

  it.each(UNREAD)('leaves the builder that is open when a copy is refused and who the person is, read again, %s', async (_name, again) => {
    const { copy, refuseCopy } = await copying(unreread(again));
    await copy();
    await press(/New pattern/);
    await refuseCopy();
    expect(screen.queryByRole('region', { name: 'New pattern' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Run Alpha' })).toBeTruthy();
  });

  it.each(UNREAD)('keeps the focus in an open menu whose entries leave while who the person is, read again, %s', async (_name, again) => {
    const { copy, refuseCopy } = await copying(unreread(again));
    await copy();
    await press('More: Alpha');
    screen.getByRole('menuitem', { name: 'Rename' }).focus();
    await refuseCopy();
    const run = screen.getByRole('menuitem', { name: 'Run' });
    expect(screen.getAllByRole('menuitem')).toEqual([run]);
    expect(document.activeElement).toBe(run);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  /** The menu of an unavailable pattern, open when a refused copy leaves it nothing to hold; `decide` answers the read of who the person is. */
  const emptied = async () => {
    let reads = 0;
    let decide: (answer: ApiResult<MeResponse>) => void = () => undefined;
    const investigator = me({ capabilities: ['explore', 'save', 'export', 'ai'], identityMode: 'user_based', sources: GRANTED });
    const { copy, refuseCopy } = await copying(async () => (++reads === 1 ? { ok: true, value: investigator } : new Promise((resolve) => (decide = resolve))));
    await copy();
    await press('More: Old');
    await refuseCopy();
    return async (answer: ApiResult<MeResponse>) => {
      await act(async () => decide(answer));
      await settle();
    };
  };

  it('closes a menu left with nothing to hold, and gives the focus to its button when there is something again', async () => {
    const decide = await emptied();
    expect(screen.queryByRole('menu')).toBeNull();
    await decide({ ok: true, value: viewer });
    expect(screen.queryByRole('menu')).toBeNull();
    const trigger = screen.getByRole('button', { name: 'More: Old' });
    expect(document.activeElement).toBe(trigger);
    await userEvent.keyboard('{Enter}');
    const items = within(screen.getByRole('menu', { name: 'Old' })).getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(items[1]);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('leaves the focus where the person took it while the menu had nothing to hold', async () => {
    const decide = await emptied();
    const elsewhere = screen.getByRole('button', { name: 'Run Alpha' });
    elsewhere.focus();
    await decide({ ok: true, value: viewer });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  /** A Copy of a shared pattern that stays on its way until it is answered, with a list that also holds the person's own and one only Copy and change can open. */
  const copying = async (getMe: KitOptions['getMe'] = demoted()) => {
    const mine = listed({ id: ID, name: 'Alpha' });
    const stale = listed({ id: '0192f000-0000-7000-8000-000000000002', name: 'Old', ownedByYou: false, visibility: 'shared', owner: { name: 'Pat' }, availability: { status: 'unavailable', reasons: [{ code: 'unknown-entity-type' }] } });
    const theirs = listed({ id: '0192f000-0000-7000-8000-000000000003', name: 'Beta', ownedByYou: false, visibility: 'shared', owner: { name: 'Pat' } });
    const waiting = new Map<string, (result: ApiResult<SavedPattern>) => void>();
    const kit = await patternsWorkspace({ preview, getMe, patterns: { listPatterns: async () => page([mine, theirs, stale]), copyPattern: (id) => new Promise((resolve) => waiting.set(id, resolve)) } });
    await openPatterns();
    const copy = async () => {
      await press('More: Beta');
      await userEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
      await settle();
    };
    const answer = async (id: string, result: ApiResult<SavedPattern>) => {
      await act(async () => waiting.get(id)?.(result));
      await settle();
    };
    const refuseCopy = async () => answer(theirs.id, await refused());
    return { kit, mine, stale, copy, answer, refuseCopy };
  };

  it('leaves the builder that was opened while the refused copy was on its way', async () => {
    const { copy, refuseCopy } = await copying();
    await copy();
    await press(/New pattern/);
    expect(screen.getByRole('region', { name: 'New pattern' })).toBeTruthy();
    await refuseCopy();
    expect(screen.queryByRole('region', { name: 'New pattern' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Run Alpha' })).toBeTruthy();
  });

  it.each([
    ['Rename', 'Rename'],
    ['Share', 'Share'],
    ['Delete', 'Delete pattern'],
  ])('turns the confirm of an open %s dialog off when the Copy and change on its way is refused', async (item, confirm) => {
    const { kit, stale, answer } = await copying();
    await press('Copy and change');
    await press('More: Alpha');
    await userEvent.click(screen.getByRole('menuitem', { name: item }));
    expect(dialog().getByRole<HTMLButtonElement>('button', { name: confirm }).disabled).toBe(false);
    await answer(stale.id, await refused());
    expect(dialog().getByRole('alert').textContent).toBe(LINE);
    expect(dialog().getByRole<HTMLButtonElement>('button', { name: confirm }).disabled).toBe(true);
    expect(kit.patternCalls.filter((call) => call.method === 'changePattern' || call.method === 'deletePattern')).toEqual([]);
  });

  it('does not open the builder for a copy that succeeds after another was refused', async () => {
    const { stale, copy, answer, refuseCopy } = await copying();
    await press('Copy and change');
    await copy();
    await refuseCopy();
    await answer(stale.id, { ok: true, value: copied });
    expect(screen.queryByRole('region', { name: /pattern$|^Change pattern/i })).toBeNull();
    expect(screen.getByRole('button', { name: 'Run Alpha' })).toBeTruthy();
  });

  it('still reports a new pattern as saved when only its sharing is refused', async () => {
    const stored = savedPatternSchema.parse({ id: ID, sourceId: 'a', name: 'Mine', askForStartingEntity: true, anchor: null, visibility: 'private', lastRunAt: null, createdAt: '2026-11-12T10:00:00.000Z', updatedAt: '2026-11-12T10:00:00.000Z', version: 1, kind: 'definition', definition: {} });
    await runWorkspace({ preview, runDefinition, getMe: demoted(), patterns: { savePattern: async () => ({ ok: true, value: stored }), changePattern: refused } });
    await ran();
    await press('Save…');
    await userEvent.click(dialog().getByRole('radio', { name: 'Everyone on this source' }));
    await userEvent.click(dialog().getByRole('button', { name: 'Save' }));
    await settle();
    expect(screen.getByText(`Pattern saved, but not shared. ${LINE}`)).toBeTruthy();
    off('Edit pattern');
  });
});
