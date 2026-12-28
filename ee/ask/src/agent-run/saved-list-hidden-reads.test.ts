import { entityViewKey, runShortIdOf, savedCheckedListDocumentSchema, type AgentCheckFigure, type SavedCheckedListDocument } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { PERSON, PLAN, RUN, SOURCE } from './checked-list-test-support.js';
import { savedListOf, type SavedListDisplay } from './checked-list.js';
import { showRig } from './save-route-test-support.js';

const PACKS = [
  { open: 'Parcels of one sender', visibleType: 'parcel', hiddenType: 'vault' },
  { open: 'Items of one holder', visibleType: 'item', hiddenType: 'depot' },
];

const exact = (value: number) => ({ quality: 'exact', value }) as const;
const read = (value: number): AgentCheckFigure => ({ kind: 'read', unit: 'entities', count: exact(value) });
const found = (value: number): AgentCheckFigure => ({ kind: 'finding', unit: 'findings', count: exact(value), withinInput: true });
const searched = (value: number, of?: number): AgentCheckFigure => ({ kind: 'work', unit: 'starts', count: exact(value), ...(of === undefined ? {} : { of }) });
const UNREAD: AgentCheckFigure = { kind: 'source', unit: 'unread', count: { quality: 'unknown' } };

/** What one saved check came to: its state, its figures and the keys it read. */
interface Came {
  readonly state: 'completed' | 'partial';
  readonly notDone?: readonly string[];
  readonly figures: readonly AgentCheckFigure[];
  readonly keys: readonly string[];
}

describe.each(PACKS)('a saved check that read what is hidden from its reader, over $visibleType and $hiddenType', ({ open, visibleType, hiddenType }) => {
  const seen = entityViewKey({ sourceId: SOURCE, entityType: visibleType, stableId: 'V-1' });
  const unseen = ['H-1', 'H-2'].map((stableId) => entityViewKey({ sourceId: SOURCE, entityType: hiddenType, stableId }));
  const [hidden = ''] = unseen;

  const PATTERN = 'run-patterns:0';
  const documentOf = (checkId: string, came: Came): SavedCheckedListDocument =>
    savedCheckedListDocumentSchema.parse({
      listId: '0192f000-0000-7000-8000-0000000000aa',
      savedBy: PERSON,
      savedAt: '2026-01-01T00:00:00.000Z',
      runId: RUN,
      runShortId: runShortIdOf(RUN),
      sourceId: SOURCE,
      bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: PLAN, sourceIdentity: 'database-1' },
      runState: 'finished',
      references: came.keys,
      items: [
        // every saved list holds the plan's own steps beside its patterns
        ...(checkId === PATTERN ? [{ check: { checkId: 'read-selection', version: { plan: PLAN }, state: 'completed', figures: [] }, refs: [] }] : []),
        {
          check: { checkId, version: { plan: PLAN }, ...(checkId === PATTERN ? { label: open } : {}), state: came.state, ...(came.notDone === undefined ? {} : { notDone: came.notDone }), figures: came.figures },
          refs: came.keys.map((_, at) => at),
        },
      ],
    });

  const narrowed = { unmapped: new Set<string>(), unanchored: false };
  const CURRENT: SavedListDisplay = { bindings: 'current', readable: new Set([seen]), restricted: true, narrowed };
  const STALE: SavedListDisplay = { bindings: 'stale', narrowed };
  const shown = (checkId: string, came: Came, audience: 'saver' | 'other', display: SavedListDisplay = CURRENT) => savedListOf(documentOf(checkId, came), display, false, audience).items.find((item) => item.checkId === checkId);
  const readers = [
    ['the saver, current', 'saver', CURRENT],
    ['another, current', 'other', CURRENT],
    ['the saver, stale', 'saver', STALE],
    ['another, stale', 'other', STALE],
  ] as const;

  it('a check that found only hidden elements shows no figure of them', () => {
    const onlyHidden: Came = { state: 'completed', figures: [read(2), searched(2), found(2)], keys: unseen };
    const nothing: Came = { state: 'completed', figures: [searched(1), found(0)], keys: [] };
    expect(shown(PATTERN, onlyHidden, 'saver')?.figures).toEqual([]);
    for (const [, audience, display] of readers) expect(shown(PATTERN, onlyHidden, audience, display)).toEqual(shown(PATTERN, nothing, audience, display));
    // a read check: the saver keeps the check with no count; for another it is left out, as an unreadable copy is
    const readOnly: Came = { state: 'completed', figures: [read(2)], keys: unseen };
    expect(shown('read-selection', readOnly, 'saver')?.figures).toEqual([]);
    expect(shown('read-selection', readOnly, 'other')).toBeUndefined();
  });

  it('a check that found hidden and visible elements counts what remains', () => {
    const both: Came = { state: 'completed', figures: [read(3), searched(3), found(3)], keys: [seen, ...unseen] };
    const visibleOnly: Came = { state: 'completed', figures: [read(1), searched(1), found(1)], keys: [seen] };
    expect(shown(PATTERN, both, 'saver')?.figures).toEqual([read(1)]);
    for (const checkId of [PATTERN, 'read-selection', 'widen']) {
      for (const [, audience, display] of readers) expect(shown(checkId, both, audience, display)).toEqual(shown(checkId, visibleOnly, audience, display));
    }
    expect(shown('read-selection', { state: 'completed', figures: [read(3)], keys: [seen, ...unseen] }, 'other')?.figures).toEqual([read(1)]);
  });

  it.each([
    ['nothing found', [found(0), searched(4)], []],
    ['a total', [found(7), searched(1, 4)], [seen, hidden]],
    ['a ranked count and a part unread', [{ kind: 'finding', unit: 'leads', count: exact(3), withinInput: true } as const, UNREAD], [hidden]],
  ])('%s worked out over hidden elements is not told', (_how, figures, keys) => {
    for (const [, audience, display] of readers) {
      const answer = shown(PATTERN, { state: 'completed', figures, keys }, audience, display);
      expect(answer?.figures.filter((figure) => figure.kind !== 'read') ?? []).toEqual([]);
      expect(answer).toEqual(shown(PATTERN, { state: 'completed', figures: [found(9), searched(9, 9)], keys }, audience, display));
    }
  });

  it.each(['skipped-masked', 'skipped-incomplete'])('a partial check does not say that items were %s', (code) => {
    for (const [, audience, display] of readers) {
      const answer = shown(PATTERN, { state: 'partial', notDone: [code], figures: [], keys: [hidden] }, audience, display);
      if (answer !== undefined) expect(answer.notDone).toEqual(['incomplete']);
    }
    expect(shown(PATTERN, { state: 'partial', notDone: [code], figures: [], keys: [hidden] }, 'saver')?.notDone).toEqual(['incomplete']);
  });
});

describe('a saved widening of a selection that is now wholly of a hidden type', () => {
  const selected = ['H-1', 'H-2'].map((stableId) => entityViewKey({ sourceId: SOURCE, entityType: 'Vault', stableId }));
  const reached = entityViewKey({ sourceId: SOURCE, entityType: 'Item', stableId: 'V-1' });
  const check = (checkId: string, figures: readonly AgentCheckFigure[]) => ({ checkId, version: { plan: PLAN }, state: 'completed', figures });
  const stored = (selection: readonly string[]) => ({
    saverName: '',
    document: savedCheckedListDocumentSchema.parse({
      listId: '0192f000-0000-7000-8000-0000000000aa',
      savedBy: PERSON,
      savedAt: '2026-01-01T00:00:00.000Z',
      runId: RUN,
      runShortId: runShortIdOf(RUN),
      sourceId: SOURCE,
      bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: PLAN, sourceIdentity: 'database-1' },
      runState: 'finished',
      references: [...selection, reached],
      items: [
        { check: check('read-selection', [read(selection.length)]), refs: selection.map((_, at) => at) },
        { check: check('widen', [read(1)]), refs: [selection.length] },
      ],
    }),
  });
  const widenOf = async (selection: readonly string[]) => {
    const { list } = await showRig({ stored: stored(selection), restricted: true, hidden: new Set(selected), offered: [] }).show();
    return list.items.find((item) => item.checkId === 'widen');
  };

  it('says it found no anchor, as a run of theirs would', async () => {
    expect(await widenOf(selected)).toEqual({ checkId: 'widen', version: { plan: PLAN }, state: 'not-run', reason: 'no-anchor-found', reasonClass: expect.any(String), figures: [] });
  });

  it('is shown as saved, with what remains, where the selection holds something they may see', async () => {
    expect(await widenOf([...selected, entityViewKey({ sourceId: SOURCE, entityType: 'Item', stableId: 'V-2' })])).toMatchObject({ state: 'completed', figures: [read(1)] });
  });
});
