import type { MeResponse } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import type { ApiResult } from '../api/client.js';
import { createShellData } from '../shell/shell-data.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { node } from '../state/test-data.js';
import { me } from '../test-utils.js';
import { loadGraph } from '../workspace/context-menu-kit.js';
import { applyMaskFloor, bindMaskFloor } from './mask-floor.js';
import { maskSwitchOf } from './mask-switch.js';

type Policy = 'locked' | 'revealable' | 'none';

const record = (a: Policy, b: Policy = 'none'): MeResponse =>
  me({ sources: [['a', a] as const, ['b', b] as const].map(([sourceId, policy]) => ({ sourceId, viewSensitive: true, maskedByPolicy: policy !== 'none', canReveal: policy === 'revealable', synthetic: true })) });

async function bound(person: MeResponse | undefined) {
  const answers: { value: MeResponse | undefined; reads: number; pending?: Promise<ApiResult<MeResponse>> } = { value: person, reads: 0 };
  const client = fakeClient({
    readRefs: async (request) => ({ ok: true, value: { nodes: [request.mask === true ? asked : clear], edges: [], missing: { entities: [], edges: [] } } }),
    getMe: async () => {
      answers.reads += 1;
      if (answers.pending !== undefined) return answers.pending;
      return answers.value === undefined ? { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } } : { ok: true, value: structuredClone(answers.value) };
    },
  });
  const state = createClientState();
  const shell = createShellData(client);
  bindMaskFloor(state, client, shell);
  shell.start();
  await vi.waitFor(() => expect(['ready', 'failed']).toContain(shell.getState().me.phase));
  await settled();
  return { client, state, shell, answers };
}

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const on = (state: ClientState, sourceId: string) => {
  state.bindSource(sourceId);
  return [state.mask.getState(), state.maskLocked.getState()];
};
const marked = (sourceId: string) => ({ ...node(sourceId, 'n1'), properties: [{ key: 'holder', value: 'J•••', dataClass: 'name' as const, masked: true, maskedBy: 'policy' as const }] });

const property = (value: string, masked: boolean) => ({ key: 'holder', value, dataClass: 'name' as const, masked, ...(masked ? { maskedBy: 'request' as const } : {}) });
/** The entity as a person with the grant reads it, without and with the mask. */
const clear = { ...node('a', 'n1'), properties: [property('Jane Clear', false)] };
const asked = { ...node('a', 'n1'), properties: [property('J•••', true)] };

describe('the floor a policy puts under masking', () => {
  it('turns masking on and holds it once the record says a source is masked by policy', async () => {
    const { client, state } = await bound(record('locked'));
    expect(on(state, 'a')).toEqual([true, true]);
    maskSwitchOf(state, client).turn(false);
    state.setMask(false);
    expect(state.mask.getState()).toBe(true);
    expect(on(state, 'b')).toEqual([false, false]);
  });

  it.each([
    ['no source is masked by policy', record('none')],
    ['the record could not be read', undefined],
  ])('leaves the setting to the person when %s', async (_case, person) => {
    const { state } = await bound(person);
    expect(on(state, 'a')).toEqual([false, false]);
  });

  it('keeps each source\'s own setting while the person moves between two, and each starts masked', async () => {
    const { client, state } = await bound(record('revealable', 'revealable'));
    expect(on(state, 'a')).toEqual([true, false]);
    maskSwitchOf(state, client).turn(false);
    expect(state.mask.getState()).toBe(false);
    expect(on(state, 'b')).toEqual([true, false]);
    expect(on(state, 'a')).toEqual([false, false]);
    expect([state.maskFor('a'), state.maskFor('b'), state.maskFor(null)]).toEqual([false, true, true]);
  });

  it('locks the source an answer names, ends its reveal, reads the record again and leaves the other as it is', async () => {
    const { client, state, shell, answers } = await bound(record('revealable', 'revealable'));
    for (const sourceId of ['a', 'b']) {
      state.bindSource(sourceId);
      maskSwitchOf(state, client).turn(false);
    }
    state.bindSource('a');
    answers.value = record('revealable', 'locked');
    const reads = answers.reads;
    applyMaskFloor(state, client, 'b');
    expect([state.maskFor('a'), state.maskFor('b')]).toEqual([false, true]);
    await vi.waitFor(() => expect(answers.reads).toBe(reads + 1));
    await vi.waitFor(() => expect(shell.getState().me.phase).toBe('ready'));
    await settled();
    expect(on(state, 'b')).toEqual([true, true]);
    expect(on(state, 'a')).toEqual([false, false]);
  });

  it('lifts the lock when a later record says the source may be revealed, and a reveal needs a new turn', async () => {
    const { client, state, shell, answers } = await bound(record('locked'));
    state.bindSource('a');
    loadGraph(state, [marked('a')], []);
    await settled();
    answers.value = record('revealable');
    shell.getState().reloadMe();
    await vi.waitFor(() => expect(state.maskLocked.getState()).toBe(false));
    await settled();
    expect([state.mask.getState(), state.maskLocked.getState()]).toEqual([true, false]);
    maskSwitchOf(state, client).turn(false);
    await vi.waitFor(() => expect(state.mask.getState()).toBe(false));
    expect(state.revealOf('a')).toBeDefined();
  });

  it('holds the lock for the life of the page when an answer names a source again after a record lifted it, so the view is not read over and over', async () => {
    const { client, state, shell, answers } = await bound(record('none'));
    state.bindSource('a');
    applyMaskFloor(state, client, 'a');
    await vi.waitFor(() => expect(state.maskLocked.getState()).toBe(false));
    const reads = answers.reads;
    applyMaskFloor(state, client, 'a');
    await vi.waitFor(() => expect(answers.reads).toBe(reads + 1));
    await vi.waitFor(() => expect(shell.getState().me.phase).toBe('ready'));
    await settled();
    expect([state.mask.getState(), state.maskLocked.getState()]).toEqual([true, true]);
  });

  it('lets a grant be restored after every time it was taken away, also once the record was read ahead of an answer', async () => {
    const { client, state, shell, answers } = await bound(record('revealable'));
    state.bindSource('a');
    const read = async (next: MeResponse, act: () => void) => {
      answers.value = next;
      const reads = answers.reads;
      act();
      await vi.waitFor(() => expect(answers.reads).toBeGreaterThan(reads));
      await vi.waitFor(() => expect(shell.getState().me.phase).toBe('ready'));
      await settled();
    };
    const reload = () => shell.getState().reloadMe();
    for (const turn of ['first', 'second', 'third']) {
      await read(record('locked'), () => applyMaskFloor(state, client, 'a'));
      expect([turn, state.maskLocked.getState()]).toEqual([turn, true]);
      await read(record('revealable'), reload);
      expect([turn, state.mask.getState(), state.maskLocked.getState()]).toEqual([turn, true, false]);
      maskSwitchOf(state, client).turn(false);
      expect(state.mask.getState()).toBe(false);
    }
  });

  it('lifts a lock it held against the record once a record agreed with it and a later one allows the reveal', async () => {
    const { client, state, shell, answers } = await bound(record('revealable'));
    state.bindSource('a');
    const read = async (next: MeResponse, act: () => void) => {
      answers.value = next;
      const reads = answers.reads;
      act();
      await vi.waitFor(() => expect(answers.reads).toBeGreaterThan(reads));
      await vi.waitFor(() => expect(shell.getState().me.phase).toBe('ready'));
      await settled();
    };
    const reload = () => shell.getState().reloadMe();
    for (const held of [false, true]) {
      await read(record('revealable'), () => applyMaskFloor(state, client, 'a'));
      expect(state.maskLocked.getState()).toBe(held);
    }
    await read(record('locked'), reload);
    await read(record('revealable'), reload);
    expect(state.maskLocked.getState()).toBe(false);
  });

  it('takes a record that no longer names a revealed source as access lost: the reveal ends and its values are dropped', async () => {
    const { client, state, shell, answers } = await bound(record('revealable', 'revealable'));
    loadGraph(state, [asked], []);
    maskSwitchOf(state, client).turn(false);
    await vi.waitFor(() => expect(state.revealOf('a')).toBeDefined());
    const cached = () => JSON.stringify([...state.server.getState().results.values()]);
    expect(cached()).toContain('Jane Clear');
    answers.value = me({ sources: record('revealable', 'revealable').sources.filter((source) => source.sourceId !== 'a') });
    shell.getState().reloadMe();
    await vi.waitFor(() => expect(state.revealOf('a')).toBeUndefined());
    await settled();
    expect(state.maskFor('a')).toBe(true);
    expect(state.maskLocked.getState()).toBe(true);
    expect(cached()).not.toContain('Jane Clear');
    // a record that names it again gives no reveal back: that takes a new turn of the switch
    answers.value = record('revealable', 'revealable');
    shell.getState().reloadMe();
    await vi.waitFor(() => expect(state.maskLocked.getState()).toBe(false));
    expect([state.maskFor('a'), state.revealOf('a')]).toEqual([true, undefined]);
  });

  it('keeps a lock an answer put on while the record that was taken before it is all there is', async () => {
    const { client, state, shell, answers } = await bound(record('revealable'));
    state.bindSource('a');
    answers.pending = new Promise(() => undefined);
    applyMaskFloor(state, client, 'a');
    await vi.waitFor(() => expect(shell.getState().me.phase).toBe('loading'));
    await settled();
    expect([state.mask.getState(), state.maskLocked.getState()]).toEqual([true, true]);
  });

  it('holds masking on for the source shown when a property that was loaded says a policy masked it', async () => {
    const { state } = await bound(undefined);
    loadGraph(state, [marked('a')], []);
    await vi.waitFor(() => expect(state.maskLocked.getState()).toBe(true));
    expect(state.mask.getState()).toBe(true);
    expect(on(state, 'b')).toEqual([false, false]);
  });
});
