import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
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
import { useAccessKey } from './held-access.js';
import { heldRecord, OTHER_ALLOWANCE, TAGS, under } from './held-kit.js';

afterEach(cleanup);

function shown() {
  const state = createClientState();
  state.bindSource('a');
  state.show({ id: 'inv-1', sourceId: 'a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
  return { state, record: heldRecord(state) };
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

describe('the key a read is mounted under', () => {
  it('changes with the tags, and keeps the last one while the source has none', async () => {
    const { state, record } = shown();
    await record.readAgain();
    const { result: key } = renderHook(() => useAccessKey(state, 'a'));
    const first = key.current;
    expect(first).not.toBe('');
    await record.change(undefined);
    expect(key.current).toBe(first);
    await record.change(OTHER_ALLOWANCE);
    expect(key.current).not.toBe(first);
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
        if (reads === 1) return { ok: true, value: result([element('ent-1')]) };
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
        if (reads === 1) return { ok: true, value: { notes: [] } as never };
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
