import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftSyncOf } from '../draft/draft-sync.js';
import { renderExport, shownState } from '../exports/harness.js';
import { builderWorkspace, openBuilder } from '../patterns/builder/builder-kit.js';
import { definitionOk, PREVIEW, settle } from '../patterns/patterns-kit.js';
import { afterDebounce, ran, runButton } from '../patterns/run/run-kit.js';
import type { ClientState } from '../state/client-state.js';
import { elementKey } from '../state/keys.js';
import { key } from '../state/test-data.js';
import { me } from '../test-utils.js';
import { typedNode } from '../workspace/filters-kit.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';

vi.mock('../exports/picture.js', async (original) => ({ ...(await original<typeof import('../exports/picture.js')>()), composePicture: async () => new Blob(['final'], { type: 'image/png' }) }));

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const NOTES = 'Notes the person wrote.';

const DROPS = [
  ['another allowance', OTHER_ALLOWANCE],
  ['another identity', OTHER_IDENTITY],
] as const;

/** A draft with notes and a pinned entity, written by the sync from here on. */
function drafted(state: ClientState, client: Parameters<typeof draftSyncOf>[1], investigationId: string) {
  const nodeRef = state.investigation.getState().nodeRefs[0];
  if (nodeRef === undefined) throw new Error('the investigation holds nothing');
  state.replacePins([elementKey(nodeRef)]);
  const sync = draftSyncOf(state, client);
  sync.adopt(investigationId, { version: 4, notes: NOTES, basedOnViewId: null, writable: true });
  const investigation = state.investigation.getState();
  const pins = [...state.presentation.view.getState().pins];
  return {
    expectKept(): void {
      sync.flush();
      expect(state.investigation.getState().nodeRefs).toEqual(investigation.nodeRefs);
      expect(state.investigation.getState().edgeRefs).toEqual(investigation.edgeRefs);
      expect([...state.presentation.view.getState().pins]).toEqual(pins);
      expect(sync.stateOf(investigationId)).toEqual({ version: 4, notes: NOTES, basedOnViewId: null });
      expect(sync.needsSettle()).toBe(false);
    },
  };
}

describe('the person’s own work, when a pattern result is dropped', () => {
  it.each(DROPS)('keeps the draft, the saved patterns and the pattern as built after %s', async (_name, tags) => {
    let held = TAGS;
    const signedIn = me({ identityMode: 'user_based', sources: [under({ sourceId: 'a', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true }, TAGS)] });
    const nodes = [typedNode('x-1', 'n-a'), typedNode('x-2', 'n-a')];
    const kit = await builderWorkspace({
      me: signedIn,
      nodes,
      opened: { entityType: 'n-a', stableId: 'x-1' },
      preview: async () => ({ ok: true, value: under({ status: 'ok', preview: PREVIEW }, held) }),
      runDefinition: async () => ({ ok: true, value: under(definitionOk(['acc-2']), held) }),
    });
    const seed = { ...key('a'), mask: false };
    await act(async () => {
      kit.state.show(
        { id: 'inv-1', sourceId: 'a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 4, save: { kind: 'unsaved' }, sourceState: 'available', startingEntity: { entityType: 'n-a', stableId: 'x-1' } }, resultKeys: [seed], nodeRefs: nodes.map((node) => node.ref), edgeRefs: [] },
        [{ key: seed, result: { sourceId: 'a', nodes, edges: [] } }],
      );
    });
    await settle();
    const saveDraft = vi.spyOn(kit.client, 'saveDraft');
    const draft = drafted(kit.state, kit.client, 'inv-1');
    const record = heldRecord(kit.state);
    await settle();
    await openBuilder();
    await ran();
    expect(screen.getByRole('button', { name: 'Edit pattern' })).toBeTruthy();

    held = tags;
    await record.change(tags);
    await settle();
    expect(screen.queryByRole('button', { name: 'Edit pattern' })).toBeNull();
    draft.expectKept();
    expect(saveDraft).not.toHaveBeenCalled();
    expect(kit.patternCalls.map((call) => call.method).filter((method) => method !== 'listPatterns')).toEqual([]);
    expect(kit.definitionRuns).toHaveLength(1);
    // the pattern is still the one that was built: back in the editor, it previews and runs as it was
    await userEvent.click(screen.getByRole('button', { name: /Edit$/ }));
    await afterDebounce();
    await userEvent.click(screen.getByRole('button', { name: /^Preview/ }));
    await settle();
    await userEvent.click(runButton());
    await settle();
    expect(kit.definitionRuns).toHaveLength(2);
    expect(kit.definitionRuns[1]?.request.definition).toEqual(kit.definitionRuns[0]?.request.definition);
  });
});

describe('the person’s own work, when the export dialog drops a made pack', () => {
  it.each(DROPS)('keeps the draft after %s', async (_name, tags) => {
    const state = shownState('open');
    const record = heldRecord(state, { sourceId: 'demo' });
    await settle();
    const saveDraft = vi.fn();
    const investigationId = state.investigation.getState().id as string;
    const rendered = renderExport(state, { saveDraft, evidencePackStatus: async () => ({ ok: true, value: { available: true } }), createEvidencePack: async () => ({ ok: true, value: under({ packId: 'pack-1', sha256: 'a'.repeat(64), sizeBytes: 1200, createdAtUtc: '2026-12-11T10:15:00.000Z' }, TAGS) }) }, undefined, record.shell);
    const draft = drafted(state, rendered.client, investigationId);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    const box = within(screen.getByRole('dialog'));
    await userEvent.click(box.getByRole('radio', { name: 'Evidence pack' }));
    await userEvent.click(box.getByRole('button', { name: 'Create evidence pack' }));
    await settle();
    expect(box.getByText('Evidence pack created.')).toBeTruthy();

    await record.change(tags);
    await settle();
    expect(box.queryByText('Evidence pack created.')).toBeNull();
    draft.expectKept();
    expect(saveDraft).not.toHaveBeenCalled();
  });
});
