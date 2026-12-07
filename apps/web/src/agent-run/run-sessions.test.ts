import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { manualTimers, RUN_ID, settle } from './agent-test-kit.js';
import { createRunSessions, runMemoryKey, storedRunMemory, type KeyValueStorage } from './run-sessions.js';

function storage(): KeyValueStorage & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return { items, getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value), removeItem: (key) => void items.delete(key) };
}

const refusing: KeyValueStorage = {
  getItem: () => {
    throw new Error('refused');
  },
  setItem: () => {
    throw new Error('refused');
  },
  removeItem: () => {
    throw new Error('refused');
  },
};

describe('the run ID kept across a reload', () => {
  it('is treated as nothing when the storage refuses, and drops anything stored that is not a run ID', () => {
    const memory = storedRunMemory(refusing, 'p', 'i');
    expect(() => memory.write(RUN_ID)).not.toThrow();
    expect(memory.read()).toBeUndefined();
    const held = storage();
    held.items.set(runMemoryKey('p', 'i'), '<script>');
    expect(storedRunMemory(held, 'p', 'i').read()).toBeUndefined();
  });

  it('is kept per person and per investigation, and holds only the ID', () => {
    const held = storage();
    storedRunMemory(held, 'p', 'i').write(RUN_ID);
    expect(storedRunMemory(held, 'p', 'i').read()).toBe(RUN_ID);
    expect(storedRunMemory(held, 'q', 'i').read()).toBeUndefined();
    expect(storedRunMemory(held, 'p', 'j').read()).toBeUndefined();
    expect([...held.items.values()]).toEqual([RUN_ID]);
  });
});

describe('the one run session of the page', () => {
  it('drops the session and its remembered run when the person or the investigation changes', async () => {
    const held = storage();
    const read = vi.fn<ApiClient['getAgentRunStatus']>(async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }));
    const sessions = createRunSessions({ client: fakeClient({ getAgentRunStatus: read }), storage: held, timers: manualTimers(), newKey: () => 'k' });
    held.items.set(runMemoryKey('p', 'i'), RUN_ID);
    const first = sessions.sessionFor('p', 'i');
    expect(sessions.sessionFor('p', 'i')).toBe(first);
    await settle();
    expect(read).toHaveBeenCalledWith('i', RUN_ID);
    const second = sessions.sessionFor('p', 'j');
    expect(second).not.toBe(first);
    expect(held.items.has(runMemoryKey('p', 'i'))).toBe(false);
    expect(sessions.heldFor('p', 'i')).toBeUndefined();
    expect(sessions.heldFor('p', 'j')).toBe(second);
    sessions.dispose();
    expect(sessions.heldFor('p', 'j')).toBeUndefined();
  });
});
