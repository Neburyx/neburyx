import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CONFLICT_ENTRIES,
  ERROR_TABLE,
  agentCheckedListResponseSchema,
  savedCheckedListResponseSchema,
  type AgentCheckedListItem,
  type AgentCheckedListResponse,
  type ErrorCode,
  type SaveCheckedListResponse,
  type SavedCheckedListResponse,
} from '@neburyx/contracts';
import type { AgentCallResult, ApiClient, ApiFailure } from '../api/client.js';
import { savedListPresenceOf } from '../investigations/saved-list-presence.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { RUN_ID, settle } from './agent-test-kit.js';
import { CHECKED_LIST_COPY, SAVE_COPY } from './checked-list-copy.js';
import { SaveFoot, type SaveClient } from './checked-list-save.js';
import { createCheckedList } from './checked-list-view.js';
import { AGENT_COPY } from './copy.js';

afterEach(cleanup);

const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const LIST_ID = '0192f000-0000-7000-8000-0000000000b1';
const PLAN_VERSION = 'look-for-me:3c9e1f0a1b2c3d4e5f607182';
const NOW = new Date('2026-12-07T23:30:00.000Z');
const TODAY = '2026-12-07T22:14:00.000Z';
const EARLIER_THIS_YEAR = '2026-12-03T22:14:00.000Z';
const version = { plan: PLAN_VERSION };

const ITEMS: readonly AgentCheckedListItem[] = [
  { checkId: 'widen', version, state: 'completed', figures: [{ kind: 'read', unit: 'relationships', count: { value: 18, quality: 'exact' } }] },
  { checkId: 'run-patterns:0', version: { ...version, patternList: 'list.1' }, label: 'Pattern one', state: 'not-run', reason: 'not-reached', reasonClass: 'execution', figures: [] },
];

function listOf(extra: Partial<AgentCheckedListResponse> = {}, items: readonly AgentCheckedListItem[] = ITEMS): AgentCheckedListResponse {
  const counts: Record<string, number> = {};
  for (const item of items) counts[item.state] = (counts[item.state] ?? 0) + 1;
  return agentCheckedListResponseSchema.parse({ runId: RUN_ID, runState: 'finished', planVersion: PLAN_VERSION, counts, items, ...extra });
}

const serverFailure = (code: ErrorCode, details?: Record<string, unknown>): ApiFailure =>
  ({ code, message: ERROR_TABLE[code].message, retryable: ERROR_TABLE[code].retryable, traceId: 't-1', ...(details === undefined ? {} : { details }) }) as unknown as ApiFailure;
const NOT_FOUND = serverFailure('NOT_FOUND');
const saved = (savedAt: string): AgentCallResult<SaveCheckedListResponse> => ({ ok: true, value: { listId: LIST_ID, savedAt, runShortId: RUN_ID.slice(0, 8) } });
const refused = (failure: ApiFailure): AgentCallResult<SaveCheckedListResponse> => ({ ok: false, failure });

/** Another run, started within the same minute as the test's run: its short ID is the same. */
const OTHER_RUN = '0192f000-0000-7000-8000-000000000002';

/** A saved list of the investigation as the read route answers it, of this run or of another. */
function savedList(runId: string, savedAt = EARLIER_THIS_YEAR): AgentCallResult<SavedCheckedListResponse> {
  return { ok: true, value: savedCheckedListResponseSchema.parse({ savedAt, runShortId: runId.slice(0, 8), list: listOf({ runId }) }) };
}

interface Rig {
  readonly list?: AgentCheckedListResponse;
  readonly saves?: readonly (AgentCallResult<SaveCheckedListResponse> | Promise<AgentCallResult<SaveCheckedListResponse>>)[];
  readonly earlier?: AgentCallResult<SavedCheckedListResponse>;
  readonly readOnly?: boolean;
  /** What the read of the investigation said of a saved list before the foot is drawn; absent, nothing said it. */
  readonly told?: boolean;
}

/** The Checked list tab's body and foot over a counting client, under an investigation that is open or read-only; the clock is fixed. */
async function drawn({ list = listOf(), saves = [saved(TODAY)], earlier = { ok: false, failure: NOT_FOUND }, readOnly = false, told }: Rig = {}) {
  const saveCalls: string[] = [];
  const readCalls: string[] = [];
  const client: Pick<ApiClient, 'getAgentRunCheckedList' | 'saveCheckedList' | 'getSavedCheckedList'> = {
    getAgentRunCheckedList: async () => ({ ok: true, value: list }),
    saveCheckedList: (investigationId, runId) => {
      saveCalls.push(`${investigationId} ${runId}`);
      const answer = saves[Math.min(saveCalls.length - 1, saves.length - 1)];
      if (answer === undefined) throw new Error('no answer');
      return Promise.resolve(answer);
    },
    getSavedCheckedList: async (investigationId, mask) => {
      readCalls.push(`${investigationId} ${String(mask)}`);
      return earlier;
    },
  };
  const { body: Body, foot: Foot } = createCheckedList(client, () => NOW);
  const state = createClientState();
  state.show(
    {
      id: INVESTIGATION,
      sourceId: 'source-a',
      record: { title: 'T', caseRef: null, status: readOnly ? 'closed' : 'open', readOnly, version: 1, save: { kind: 'unsaved' }, sourceState: 'available' },
      resultKeys: [],
      nodeRefs: [],
      edgeRefs: [],
    },
    [],
  );
  if (told !== undefined) savedListPresenceOf(state).fromRead(INVESTIGATION, told, savedListPresenceOf(state).readStarted());
  function View({ mask = false }: { readonly mask?: boolean }) {
    return (
      <ClientStateProvider state={state}>
        <Body investigationId={INVESTIGATION} runId={RUN_ID} mask={mask} />
        <Foot investigationId={INVESTIGATION} runId={RUN_ID} mask={mask} />
      </ClientStateProvider>
    );
  }
  const view = render(<View />);
  await act(settle);
  return { saveCalls, readCalls, view, View, state };
}

const foot = (): HTMLElement => document.querySelector<HTMLElement>('.checked-list-foot') ?? document.body;
const saveButton = (): HTMLElement | null => screen.queryByRole('button', { name: SAVE_COPY.save });
const footText = (): string => [...foot().querySelectorAll('p:not(.visually-hidden):not(.checked-list-fixed)')].map((line) => line.textContent).join(' | ');
const firstFootLine = (): string | null | undefined => foot().querySelector('p:not(.visually-hidden)')?.textContent;
const announced = (): string => foot().querySelector('[aria-live="polite"]')?.textContent ?? '';

/** A save the test answers when it chooses. */
function pending(): { readonly answer: Promise<AgentCallResult<SaveCheckedListResponse>>; readonly resolve: (result: AgentCallResult<SaveCheckedListResponse>) => void } {
  let resolve: (result: AgentCallResult<SaveCheckedListResponse>) => void = () => undefined;
  const answer = new Promise<AgentCallResult<SaveCheckedListResponse>>((done) => {
    resolve = done;
  });
  return { answer, resolve };
}

describe('Save checked list: nothing is saved but by a press', () => {
  it('NeverSavesByItself: no save request when the tab renders, its masking changes, the clock runs, the window unloads or the tab goes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { saveCalls, view, View } = await drawn();
      expect(saveButton()).not.toBeNull();
      view.rerender(<View mask />);
      await act(settle);
      await act(async () => {
        vi.advanceTimersByTime(10 * 60_000);
      });
      fireEvent(window, new Event('beforeunload'));
      fireEvent(window, new Event('pagehide'));
      document.dispatchEvent(new Event('visibilitychange'));
      view.unmount();
      expect(saveCalls).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('OneClickOneRequest: two quick clicks, then Enter and Space while it works, send one request; the button reads Saving…, is busy and off, and the two sentences stay', async () => {
    const save = pending();
    const { saveCalls } = await drawn({ saves: [save.answer] });
    const button = saveButton();
    if (button === null) throw new Error('no Save button');
    await userEvent.dblClick(button);
    const busy = screen.getByRole('button', { name: SAVE_COPY.saving });
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('aria-disabled')).toBe('true');
    busy.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    expect(saveCalls).toEqual([`${INVESTIGATION} ${RUN_ID}`]);
    expect(footText()).toBe(`${SAVE_COPY.saving}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved}`);
    await act(async () => save.resolve(saved(TODAY)));
    await userEvent.keyboard('{Enter}');
    expect(saveCalls).toHaveLength(1);
  });
});

describe('Save checked list: what an answer shows', () => {
  it('ShowsSavedState: a 201 shows the saved chip with the time alone on the same UTC day and the two sentences, takes the button away, says so politely and keeps the focus in the foot', async () => {
    await drawn({ saves: [saved(TODAY)] });
    saveButton()?.focus();
    await userEvent.keyboard('{Enter}');
    await act(settle);
    expect(saveButton()).toBeNull();
    expect(foot().querySelector('.checked-list-chip')?.textContent).toBe('Saved 22:14 UTC');
    expect(footText()).toBe(`Saved 22:14 UTC${SAVE_COPY.kept} | ${SAVE_COPY.follows}`);
    expect(announced()).toBe(`Saved 22:14 UTC. ${SAVE_COPY.kept}`);
    expect(foot().contains(document.activeElement)).toBe(true);
  });

  it('AlreadySavedShowsSaved: an already-saved answer shows the same saved state with the earlier time and its date', async () => {
    await drawn({ saves: [refused(serverFailure('CONFLICT', { reason: 'already-saved', savedListId: LIST_ID, savedAt: EARLIER_THIS_YEAR }))] });
    await userEvent.click(saveButton() ?? document.body);
    await act(settle);
    expect(saveButton()).toBeNull();
    expect(footText()).toBe(`Saved 3 Dec, 22:14 UTC${SAVE_COPY.kept} | ${SAVE_COPY.follows}`);
  });

  it.each(['record-no-longer-valid', 'source-changed'])('StaleSaysNothingSpecific (%s): the one stale sentence, nothing saved, no Save offered again', async (reason) => {
    await drawn({ saves: [refused(serverFailure('CONFLICT', reason === 'source-changed' ? { reason, sourceState: 'repointed' } : { reason }))] });
    saveButton()?.focus();
    await userEvent.keyboard('{Enter}');
    await act(settle);
    expect(footText()).toBe(SAVE_COPY.stale);
    expect(screen.queryByRole('button')).toBeNull();
    expect(foot().textContent).not.toMatch(/Saved/);
    expect(foot().contains(document.activeElement)).toBe(true);
  });

  it.each<[string, ApiFailure]>([
    ['the audit could not be written', serverFailure('AUDIT_UNAVAILABLE')],
    ['the network failed', { code: 'NETWORK_UNAVAILABLE' }],
    ['the server failed', serverFailure('INTERNAL_ERROR')],
    ['the answer could not be read', { code: 'SCHEMA_MISMATCH' }],
  ])('AuditUnavailableOffersRetry (%s): the list stays, the red line says nothing was kept, and Try again sends one new request', async (_, failure) => {
    const { saveCalls } = await drawn({ saves: [refused(failure), saved(TODAY)] });
    await userEvent.click(saveButton() ?? document.body);
    await act(settle);
    expect(screen.getByRole('alert').textContent).toBe(SAVE_COPY.notSaved);
    expect(foot().textContent).not.toMatch(/Saved/);
    expect(document.querySelectorAll('.checked-list-card')).toHaveLength(2);
    const retry = screen.getByRole('button', { name: AGENT_COPY.tryAgain });
    await userEvent.dblClick(retry);
    await act(settle);
    expect(saveCalls).toHaveLength(2);
    expect(foot().querySelector('.checked-list-chip')?.textContent).toBe('Saved 22:14 UTC');
  });

  it('RecordEnded: a not-found answer says the record has ended, with no button and no Until you save sentence', async () => {
    await drawn({ saves: [refused(NOT_FOUND)] });
    await userEvent.click(saveButton() ?? document.body);
    await act(settle);
    expect(footText()).toBe(SAVE_COPY.recordEnded);
    expect(screen.queryByRole('button')).toBeNull();
    expect(foot().textContent).not.toContain(SAVE_COPY.untilSaved);
  });

  it('a save still out when the run changes is never shown on the foot of the next run', async () => {
    const save = pending();
    const client: SaveClient = { saveCheckedList: () => save.answer, getSavedCheckedList: async () => ({ ok: false, failure: NOT_FOUND }) };
    const state = createClientState();
    state.show(
      {
        id: INVESTIGATION,
        sourceId: 'source-a',
        record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' }, sourceState: 'available' },
        resultKeys: [],
        nodeRefs: [],
        edgeRefs: [],
      },
      [],
    );
    const Foot = ({ runId }: { readonly runId: string }) => (
      <ClientStateProvider state={state}>
        <SaveFoot client={client} investigationId={INVESTIGATION} runId={runId} mask={false} list={listOf({ runId })} now={() => NOW} />
      </ClientStateProvider>
    );
    const view = render(<Foot runId={RUN_ID} />);
    await act(settle);
    await userEvent.click(saveButton() ?? document.body);
    view.rerender(<Foot runId={OTHER_RUN} />);
    await act(settle);
    save.resolve(saved(TODAY));
    await act(settle);
    expect(foot().querySelector('.checked-list-chip')).toBeNull();
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved}`);
  });

  it('ReadOnlyDisablesWithTooltip: on a read-only investigation the button is off but focusable with its tip, the closed sentence replaces Until you save, a press sends nothing and the saved list is not read', async () => {
    const { saveCalls, readCalls } = await drawn({ readOnly: true });
    const button = saveButton();
    if (button === null) throw new Error('no Save button');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.hasAttribute('disabled')).toBe(false);
    expect(screen.getByRole('tooltip').textContent).toBe(SAVE_COPY.closedTip);
    expect(button.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id);
    await userEvent.tab();
    while (document.activeElement !== button && document.activeElement !== document.body) await userEvent.tab();
    expect(document.activeElement).toBe(button);
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    await userEvent.click(button);
    expect(saveCalls).toEqual([]);
    expect(readCalls).toEqual([]);
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.closedTip} | ${SAVE_COPY.closed}`);
    expect(foot().textContent).not.toContain(SAVE_COPY.untilSaved);
  });

  it('a read-only answer from the server shows the closed state and sends nothing more', async () => {
    const { saveCalls } = await drawn({ saves: [refused(serverFailure('CONFLICT', { reason: 'investigation-read-only', status: 'closed' }))] });
    await userEvent.click(saveButton() ?? document.body);
    await act(settle);
    expect(footText()).toContain(SAVE_COPY.closed);
    await userEvent.click(saveButton() ?? document.body);
    expect(saveCalls).toHaveLength(1);
  });
});

describe('Save checked list: the header entry', () => {
  it('a save, or an answer that the run is saved already, makes the investigation one with a saved list; a refused save does not', async () => {
    const outcomes: boolean[] = [];
    for (const answer of [saved(TODAY), refused(serverFailure('CONFLICT', { reason: 'already-saved', savedListId: LIST_ID, savedAt: EARLIER_THIS_YEAR })), refused(serverFailure('INTERNAL_ERROR'))]) {
      const { state } = await drawn({ saves: [answer] });
      await userEvent.click(saveButton() ?? document.body);
      await act(settle);
      outcomes.push(savedListPresenceOf(state).held.getState().has(INVESTIGATION));
      cleanup();
    }
    expect(outcomes).toEqual([true, true, false]);
  });
});

describe('Save checked list: which lists can be saved', () => {
  it('NoButtonWithoutARecord: a list built from the audit has no button and no Until you save sentence, only the sentence that it cannot be saved, and the saved list is not read', async () => {
    const { readCalls } = await drawn({
      list: listOf(
        { runState: 'cancelled', source: 'audit' },
        ITEMS.map((item) => ({ ...item, figures: [] })),
      ),
    });
    expect(screen.queryByRole('button')).toBeNull();
    expect(footText()).toBe(SAVE_COPY.notSaveable);
    expect(document.querySelector('.checked-list-total')).toBeNull();
    expect(readCalls).toEqual([]);
  });

  it('RecordEnded on display: the audit list of a run that had a result says its record has ended, and one that never had one that it cannot be saved', async () => {
    const auditItems = ITEMS.map((item) => ({ ...item, figures: [] }));
    for (const runState of ['finished', 'found-nothing'] as const) {
      await drawn({ list: listOf({ runState, source: 'audit' }, auditItems) });
      expect(footText()).toBe(SAVE_COPY.recordEnded);
      expect(screen.queryByRole('button')).toBeNull();
      cleanup();
    }
    await drawn({ list: listOf({ runState: 'limit-reached', source: 'audit' }, auditItems) });
    expect(footText()).toBe(SAVE_COPY.recordEnded);
    cleanup();
    await drawn({
      list: listOf(
        { runState: 'limit-reached', source: 'audit' },
        auditItems.filter((item) => item.state !== 'completed'),
      ),
    });
    expect(footText()).toBe(SAVE_COPY.notSaveable);
  });

  it('a found-nothing run’s list is saveable with the default footer', async () => {
    await drawn({ list: listOf({ runState: 'found-nothing' }) });
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved}`);
  });

  it('a partial list adds that it is saved as partial', async () => {
    await drawn({ list: listOf({ runState: 'limit-reached', resultKind: 'partial', limit: 'time' }) });
    expect(document.querySelector('.checked-list-banner')?.textContent).toBe('Partial: the run stopped at the time limit. What it checked is listed below.');
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved} | ${SAVE_COPY.savedAsPartial}`);
  });

  it('FooterWordsVerbatim: the unsaved footer carries the frame’s two sentences and the primary button', async () => {
    await drawn();
    expect(saveButton()?.className).toBe('primary');
    expect(foot().querySelector('.checked-list-save-lead')?.textContent).toBe('Until you save, the list ends with this run.');
    expect(footText()).toContain('Saves check versions, run ids, outcomes, coverage and references to evidence. No source values are saved.');
  });

  it('says a save replaces the earlier saved list of another run, even one with the same short ID, read under the viewer’s masking, and shows the new time after the save', async () => {
    const { readCalls } = await drawn({ earlier: savedList(OTHER_RUN) });
    expect(readCalls).toEqual([`${INVESTIGATION} false`]);
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved} | ${SAVE_COPY.replaces}`);
    await userEvent.click(saveButton() ?? document.body);
    await act(settle);
    expect(foot().querySelector('.checked-list-chip')?.textContent).toBe('Saved 22:14 UTC');
  });

  it('shows this run’s list as saved, with its time, when the saved list is this run’s, and claims nothing when the read fails', async () => {
    await drawn({ earlier: savedList(RUN_ID) });
    expect(saveButton()).toBeNull();
    expect(footText()).toBe(`Saved 3 Dec, 22:14 UTC${SAVE_COPY.kept} | ${SAVE_COPY.follows}`);
    cleanup();
    await drawn({ earlier: { ok: false, failure: serverFailure('INTERNAL_ERROR') } });
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved}`);
  });

  it('reads no saved list where the read of the investigation said there is none, and shows Save as for none', async () => {
    const { readCalls } = await drawn({ told: false });
    expect(readCalls).toEqual([]);
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved}`);
  });

  it('follows a later read of the investigation while the foot is open: none makes no read, then a yes reads the list once', async () => {
    const { readCalls, state } = await drawn({ told: false, earlier: savedList(OTHER_RUN) });
    expect(readCalls).toEqual([]);
    const presence = savedListPresenceOf(state);
    await act(async () => {
      presence.fromRead(INVESTIGATION, true, presence.readStarted());
      await settle();
    });
    expect(readCalls).toEqual([`${INVESTIGATION} false`]);
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved} | ${SAVE_COPY.replaces}`);
  });

  it('makes no read after a save from a foot that knew there was none', async () => {
    const { readCalls, saveCalls } = await drawn({ told: false });
    await userEvent.click(saveButton() ?? document.body);
    await act(settle);
    expect(saveCalls).toEqual([`${INVESTIGATION} ${RUN_ID}`]);
    expect(readCalls).toEqual([]);
    expect(foot().querySelector('.checked-list-chip')?.textContent).toBe('Saved 22:14 UTC');
  });

  it('reads the saved list once where nothing said whether there is one, and a not-found answer reads as none', async () => {
    const { readCalls } = await drawn();
    expect(readCalls).toEqual([`${INVESTIGATION} false`]);
    expect(footText()).toBe(`${SAVE_COPY.save}${SAVE_COPY.untilSaved} | ${SAVE_COPY.whatIsSaved}`);
  });

  it('reads the saved list once where the read of the investigation said there is one, and shows this run’s as saved', async () => {
    const { readCalls } = await drawn({ told: true, earlier: savedList(RUN_ID) });
    expect(readCalls).toEqual([`${INVESTIGATION} false`]);
    expect(footText()).toBe(`Saved 3 Dec, 22:14 UTC${SAVE_COPY.kept} | ${SAVE_COPY.follows}`);
  });

  it("FixedLineFirstInTheFoot: the fixed line is the foot's first line, above the Save row or the Saved chip, in every state, and not in the body", async () => {
    const inBody = () => document.querySelector('.checked-list')?.textContent ?? '';
    await drawn();
    expect(firstFootLine()).toBe(CHECKED_LIST_COPY.fixedLine);
    expect(foot().querySelector('.checked-list-fixed + .visually-hidden + .checked-list-save .checked-list-save-row button')?.textContent).toBe(SAVE_COPY.save);
    expect(inBody()).not.toContain(CHECKED_LIST_COPY.fixedLine);
    await userEvent.click(saveButton() ?? document.body);
    await act(settle);
    expect(firstFootLine()).toBe(CHECKED_LIST_COPY.fixedLine);
    expect(foot().querySelector('.checked-list-fixed + .visually-hidden + .checked-list-saved .checked-list-chip')?.textContent).toBe('Saved 22:14 UTC');
    expect(inBody()).not.toContain(CHECKED_LIST_COPY.fixedLine);
    for (const rig of [
      { readOnly: true },
      { saves: [refused(NOT_FOUND)] },
      {
        list: listOf(
          { runState: 'cancelled', source: 'audit' },
          ITEMS.map((item) => ({ ...item, figures: [] })),
        ),
      },
    ]) {
      cleanup();
      await drawn(rig);
      if (rig.saves !== undefined) {
        await userEvent.click(saveButton() ?? document.body);
        await act(settle);
      }
      expect(firstFootLine()).toBe(CHECKED_LIST_COPY.fixedLine);
      expect(inBody()).not.toContain(CHECKED_LIST_COPY.fixedLine);
    }
  });
});
