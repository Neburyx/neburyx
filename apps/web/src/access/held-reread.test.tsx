import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useMemo, type ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { createRunSessions } from '../agent-run/run-sessions.js';
import { ApiClientProvider } from '../api/client-context.js';
import { fakeClient } from '../api/fake-client.js';
import { useChatList } from '../assistant/chat-list/use-chat-list.js';
import { CanvasCommandsProvider } from '../canvas/canvas-commands.js';
import { ScreeningPanel } from '../screening/screening-panel.js';
import { element, ID, result } from '../screening/screening-fixtures.js';
import { SCREENING_COPY } from '../screening/copy.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { useNotes } from '../summary/use-notes.js';
import { heldRecord, OTHER_ALLOWANCE, OTHER_IDENTITY, TAGS, under } from './held-kit.js';
import { keepReply, useKept } from './kept.js';

afterEach(cleanup);

function shown() {
  const state = createClientState();
  state.bindSource('a');
  state.show({ id: 'inv-1', sourceId: 'a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
  return { state, record: heldRecord(state) };
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

function replyRig(first: object) {
  const { state, record } = shown();
  const asked = { again: 0 };
  const useReply = ({ reply }: { readonly reply: object | undefined }) => {
    // held as it arrives, once, as a read of the server's holds it
    const held = useMemo(() => (reply === undefined ? undefined : keepReply('a', reply)), [reply]);
    return useKept(state, held, () => (asked.again += 1));
  };
  const view = renderHook(useReply, {
    initialProps: { reply: first as object | undefined },
    wrapper: ({ children }: { readonly children: ReactNode }) => <>{record.within(children)}</>,
  });
  return { state, record, asked, view };
}

describe('a reply read from what the server keeps', () => {
  it('is drawn under the tags of the record, and not under others: it is read again', async () => {
    const reply = under({}, TAGS);
    const { record, asked, view } = replyRig(reply);
    await record.readAgain();
    await settle();
    expect(view.result.current.withheld).toBeUndefined();
    await record.change(OTHER_ALLOWANCE);
    expect(view.result.current.withheld).toBe('checking');
    expect(asked.again).toBe(1);
    await act(async () => view.rerender({ reply: under({}, OTHER_ALLOWANCE) }));
    expect(view.result.current.withheld).toBeUndefined();
    expect(asked.again).toBe(1);
  });

  it('reads the record again for a reply newer than it, and draws the reply once the record agrees', async () => {
    const { record, view } = replyRig(under({}, TAGS));
    await record.readAgain();
    await settle();
    record.changeQuietly(OTHER_ALLOWANCE);
    const before = record.reads();
    await act(async () => view.rerender({ reply: under({}, OTHER_ALLOWANCE) }));
    await settle();
    expect(record.reads()).toBeGreaterThan(before);
    expect(view.result.current.withheld).toBeUndefined();
  });

  it('asks the person after two reads that still do not stand, and Try again starts over', async () => {
    const { record, asked, view } = replyRig(under({}, TAGS));
    await record.readAgain();
    await settle();
    for (let round = 0; round < 3; round += 1) await act(async () => view.rerender({ reply: under({}, OTHER_IDENTITY) }));
    await settle();
    expect(view.result.current.withheld).toBe('unchecked');
    expect(asked.again).toBe(2);
    await act(async () => view.result.current.retry());
    expect(asked.again).toBeGreaterThan(2);
  });

  it('is not drawn when it names no access on a tagged source, and is read again', async () => {
    const { record, asked, view } = replyRig({});
    await record.readAgain();
    await settle();
    expect(view.result.current.withheld).not.toBeUndefined();
    expect(asked.again).toBeGreaterThan(0);
  });

  it('is not drawn while the record cannot be read, though it was on screen', async () => {
    const { record, view } = replyRig(under({}, TAGS));
    await record.readAgain();
    await settle();
    record.fail();
    await record.readAgain();
    expect(view.result.current.withheld).toBe('unchecked');
  });

  it('is not drawn while its source has no tag, nor is one that arrives meanwhile, until the tag is back', async () => {
    const reply = under({}, TAGS);
    const { record, view } = replyRig(reply);
    await record.readAgain();
    await settle();
    await record.change(undefined);
    expect(view.result.current.withheld).toBe('unchecked');
    await act(async () => view.rerender({ reply: under({}, TAGS) }));
    expect(view.result.current.withheld).toBe('unchecked');
    await record.change(TAGS);
    expect(view.result.current.withheld).toBeUndefined();
  });
});

describe('results the server keeps, when access changes', () => {
  it('reads a screening result again and draws nothing of the old one meanwhile', async () => {
    const { state, record } = shown();
    await record.readAgain();
    state.presentation.openScreening(ID);
    let reads = 0;
    const client = fakeClient({
      readScreening: async () => {
        reads += 1;
        if (reads === 1) return { ok: true, value: under(result([element('ent-1')]), TAGS) };
        return new Promise(() => undefined);
      },
    });
    await act(async () => {
      render(
        <ApiClientProvider client={client}>
          <ClientStateProvider state={state}>
            {record.within(
              <CanvasCommandsProvider>
                <ScreeningPanel onClose={() => undefined} />
              </CanvasCommandsProvider>,
            )}
          </ClientStateProvider>
        </ApiClientProvider>,
      );
    });
    await settle();
    const before = reads;
    await record.readAgain();
    expect(reads).toBe(before);
    await record.change(OTHER_ALLOWANCE);
    expect(reads).toBe(before + 1);
    expect(screen.queryByText(SCREENING_COPY.noMatch, { exact: false })).toBeNull();
  });

  it('drops the AI notes read and reads them again', async () => {
    const { state, record } = shown();
    await record.readAgain();
    let reads = 0;
    const client = fakeClient({
      readAiNotes: async () => {
        reads += 1;
        if (reads === 1) return { ok: true, value: under({ entries: [], skipped: [] }, TAGS) as never };
        return new Promise(() => undefined);
      },
    });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>{record.within(children)}</ClientStateProvider>
      </ApiClientProvider>
    );
    const { result: notes } = renderHook(() => useNotes(0, 1), { wrapper });
    await settle();
    expect(notes.current.stage.kind).toBe('ready');
    await record.change(OTHER_ALLOWANCE);
    expect(reads).toBe(2);
    expect(notes.current.stage.kind).toBe('loading');
  });

  it('reads the record again for a row made under access it does not give, and says the list has rows hidden', async () => {
    const { state, record } = shown();
    await record.readAgain();
    const before = record.reads();
    const row = under({ investigationId: 'inv-1', title: 'Chat of a', caseRef: null, sourceId: 'a', sourceAlias: 'a', sourceState: 'available' as const, lastQuestionAt: new Date().toISOString(), turns: 1 }, OTHER_ALLOWANCE);
    const client = fakeClient({ listAssistantThreads: async () => ({ ok: true, value: { items: [row as never], nextCursor: null } }) });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>{record.within(children)}</ClientStateProvider>
      </ApiClientProvider>
    );
    const { result: list } = renderHook(() => useChatList(undefined, 0), { wrapper });
    await settle();
    expect(list.current.state.rows).toHaveLength(0);
    expect(list.current.hidden).toBe(true);
    expect(record.reads()).toBe(before + 1);
  });

  it('reads the list once more for rows it cannot draw, and then leaves it to the person', async () => {
    const { state, record } = shown();
    await record.readAgain();
    let reads = 0;
    const row = under({ investigationId: 'inv-1', title: 'Chat of a', caseRef: null, sourceId: 'a', sourceAlias: 'a', sourceState: 'available' as const, lastQuestionAt: new Date().toISOString(), turns: 1 }, OTHER_ALLOWANCE);
    let slow = false;
    const client = fakeClient({
      listAssistantThreads: async () => {
        reads += 1;
        return slow ? new Promise(() => undefined) : { ok: true, value: { items: [row as never], nextCursor: null } };
      },
    });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>{record.within(children)}</ClientStateProvider>
      </ApiClientProvider>
    );
    const { result: list } = renderHook(() => useChatList(undefined, 0), { wrapper });
    await settle();
    await settle();
    expect(reads).toBe(2);
    expect(list.current.state.rows).toHaveLength(0);
    expect(list.current.held).toBeDefined();
    await act(async () => list.current.held?.again());
    await settle();
    expect(reads).toBeGreaterThan(2);
    // the line stands while the read Retry started is out
    slow = true;
    await act(async () => list.current.held?.again());
    expect(list.current.held?.sources).toEqual([{ sourceId: 'a', name: 'a' }]);
  });

  it('says rows are left out where the read made after a change fails, and keeps the sources it left out', async () => {
    const { state, record } = shown();
    await record.readAgain();
    let fails = false;
    const row = under({ investigationId: 'inv-1', title: 'Chat of a', caseRef: null, sourceId: 'a', sourceAlias: 'First', sourceState: 'available' as const, lastQuestionAt: new Date().toISOString(), turns: 1 }, TAGS);
    const client = fakeClient({ listAssistantThreads: async () => (fails ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : { ok: true, value: { items: [row as never], nextCursor: null } }) });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>{record.within(children)}</ClientStateProvider>
      </ApiClientProvider>
    );
    const { result: list } = renderHook(() => useChatList(undefined, 0), { wrapper });
    await settle();
    expect(list.current.state.rows).toHaveLength(1);
    fails = true;
    await record.change(OTHER_ALLOWANCE);
    await settle();
    expect(list.current.state.rows).toHaveLength(0);
    expect(list.current.held?.sources).toEqual([{ sourceId: 'a', name: 'First' }]);
    expect(list.current.listed('inv-1')).toBe(true);
  });

  it('says the rows are left out once a read after a change has lasted, where all of them are', async () => {
    const { state, record } = shown();
    await record.readAgain();
    let slow = false;
    const row = under({ investigationId: 'inv-1', title: 'Chat of a', caseRef: null, sourceId: 'a', sourceAlias: 'First', sourceState: 'available' as const, lastQuestionAt: new Date().toISOString(), turns: 1 }, TAGS);
    const client = fakeClient({ listAssistantThreads: async () => (slow ? new Promise(() => undefined) : { ok: true, value: { items: [row as never], nextCursor: null } }) });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>{record.within(children)}</ClientStateProvider>
      </ApiClientProvider>
    );
    const { result: list } = renderHook(() => useChatList(undefined, 0), { wrapper });
    await settle();
    slow = true;
    await record.change(OTHER_ALLOWANCE);
    expect(list.current.state.rows).toHaveLength(0);
    expect(list.current.held).toBeUndefined();
    await waitFor(() => expect(list.current.held?.sources).toEqual([{ sourceId: 'a', name: 'First' }]), { timeout: 2_000 });
  });

  it('draws no chat row while its source has no tag or the record cannot be read, and draws it again when the tag returns', async () => {
    const { state, record } = shown();
    await record.readAgain();
    const row = under({ investigationId: 'inv-1', title: 'Chat of a', caseRef: null, sourceId: 'a', sourceAlias: 'a', sourceState: 'available' as const, lastQuestionAt: new Date().toISOString(), turns: 1 }, TAGS);
    const client = fakeClient({ listAssistantThreads: async () => ({ ok: true, value: { items: [row as never], nextCursor: null } }) });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>{record.within(children)}</ClientStateProvider>
      </ApiClientProvider>
    );
    const { result: list } = renderHook(() => useChatList(undefined, 0), { wrapper });
    await settle();
    await record.change(undefined);
    await settle();
    expect(list.current.state.rows).toHaveLength(0);
    expect(list.current.held).toBeDefined();
    await record.change(TAGS);
    await settle();
    expect(list.current.state.rows).toHaveLength(1);
    record.fail();
    await record.readAgain();
    await settle();
    expect(list.current.state.rows).toHaveLength(0);
    expect(list.current.held).toBeDefined();
  });

  it('takes a chat row of the source off the list and reads the list again', async () => {
    const { state, record } = shown();
    await record.readAgain();
    let reads = 0;
    const row = under({ investigationId: 'inv-1', title: 'Chat of a', caseRef: null, sourceId: 'a', sourceAlias: 'a', sourceState: 'available' as const, lastQuestionAt: new Date().toISOString(), turns: 1 }, TAGS);
    const client = fakeClient({
      listAssistantThreads: async () => {
        reads += 1;
        if (reads === 1) return { ok: true, value: { items: [row as never], nextCursor: null } };
        return new Promise(() => undefined);
      },
    });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ApiClientProvider client={client}>
        <ClientStateProvider state={state}>{record.within(children)}</ClientStateProvider>
      </ApiClientProvider>
    );
    const { result: list } = renderHook(() => useChatList(undefined, 0), { wrapper });
    await settle();
    expect(list.current.state.rows).toHaveLength(1);
    await record.change(OTHER_ALLOWANCE);
    expect(list.current.state.rows).toHaveLength(0);
    expect(reads).toBe(2);
  });

  it('reads the run again under its remembered ID only when the access to the investigation changes', () => {
    const RUN = '0f0e0d0c-1111-2222-3333-444455556666';
    const stored = new Map<string, string>([['neburyx.agent-run:p:inv-1', RUN]]);
    const statusReads: string[] = [];
    let started = 0;
    let access: string | undefined = 'one';
    const sessions = createRunSessions({
      client: fakeClient({
        getAgentPlan: async () => new Promise(() => undefined),
        getAgentRunStatus: async (investigationId, runId) => {
          statusReads.push(`${investigationId} ${runId}`);
          return new Promise(() => undefined);
        },
        startAgentRun: async () => {
          started += 1;
          return new Promise(() => undefined);
        },
      }),
      storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) },
      timers: { now: () => 0, setTimeout: () => 0, clearTimeout: () => undefined },
      newKey: () => 'key',
      accessOf: () => access,
    });
    const first = sessions.sessionFor('p', 'inv-1');
    sessions.recheck();
    access = undefined;
    sessions.recheck();
    expect(sessions.heldFor('p', 'inv-1')).toBe(first);
    access = 'two';
    sessions.recheck();
    expect(sessions.heldFor('p', 'inv-1')).not.toBe(first);
    expect(statusReads).toEqual([`inv-1 ${RUN}`, `inv-1 ${RUN}`]);
    expect(started).toBe(0);
    sessions.dispose();
  });
});
