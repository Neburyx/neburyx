import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { cardKey } from '../groups/group-keys.js';
import { at, entityOf, keyOf, linkOf } from '../groups/group-kit.js';
import { createClientState } from '../state/client-state.js';
import { edgeKey } from '../state/keys.js';
import { me, renderApp, source, stubFactory } from '../test-utils.js';
import { registerBuiltInSlots } from './built-in-slots.js';
import { loadGraph } from './context-menu-kit.js';
import { createSlotRegistry } from './slots.js';

afterEach(cleanup);

const devices = [entityOf('kind-d', 'DV1'), entityOf('kind-d', 'DV2')];
const accounts = [entityOf('kind-a', 'A1'), entityOf('kind-a', 'A2')];
const inner = linkOf('IN', at(accounts, 0), at(accounts, 1));
const first = linkOf('M1', at(accounts, 0), at(devices, 0));
const second = linkOf('M2', at(accounts, 1), at(devices, 0));
const nodes = [...accounts, ...devices];
const card = cardKey('type:kind-a');
const frames = (): Promise<void> => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 80))));

async function workspace(collapsed = true) {
  const state = createClientState();
  loadGraph(state, nodes, [inner, first, second]);
  const slots = createSlotRegistry();
  registerBuiltInSlots(slots);
  const factory = stubFactory();
  renderApp('/explore', fakeClient({ getMe: async () => ({ ok: true, value: me() }), getSources: async () => ({ ok: true, value: { items: [source('a')], nextCursor: null } }) }), state, slots, factory.create);
  await frames();
  act(() => state.presentation.setGroups([{ id: 'type:kind-a', by: 'entityType', members: accounts.map(keyOf), collapsed }]));
  const canvas = screen.getByRole('application', { name: 'Graph canvas' });
  act(() => canvas.focus());
  const press = (key: string, held: object = {}): void => void fireEvent.keyDown(canvas, { key, ...held });
  const said = (): string => canvas.parentElement?.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? '';
  const walked = (): string | undefined => state.presentation.view.getState().focused;
  const description = (): string => document.getElementById(canvas.getAttribute('aria-describedby') ?? '')?.textContent ?? '';
  return { state, press, said, walked, description, renderers: factory.made };
}

describe('the walk over a collapsed group', () => {
  it('stops once on the card and once on a merged line, and says what each holds', async () => {
    const { press, said, walked } = await workspace();
    press('Enter');
    const stops: (readonly [string | undefined, string])[] = [[walked(), said()]];
    for (let step = 0; step < 3; step += 1) {
      press('Tab');
      stops.push([walked(), said()]);
    }
    expect(stops[0]).toEqual([card, 'kind-a, collapsed group, 2 loaded']);
    expect(stops.slice(1, 3).map(([key]) => key)).toEqual(devices.map(keyOf));
    expect(stops[3]?.[1]).toMatch(/^rel-a, 2 relationships, from kind-a to .+$/);
    press('Tab');
    expect(walked()).toBe(card);
  });

  it.each(['Enter', ' '])('opens the group with %s, selects nothing and rests on the first member', async (key) => {
    const { state, press, walked } = await workspace();
    press('Enter');
    press(key);
    expect(state.presentation.view.getState().groups[0]?.collapsed).toBe(false);
    expect(state.presentation.view.getState().selection.size).toBe(0);
    expect(walked()).toBe(keyOf(at(accounts, 0)));
  });

  it('rests on the first selected member when the card it opens holds one', async () => {
    const { state, press, said, walked } = await workspace();
    act(() => state.presentation.select([keyOf(at(accounts, 1)), edgeKey(inner.ref), edgeKey(second.ref)]));
    press('Enter');
    expect(said()).toBe('kind-a, collapsed group, 2 loaded, 1 selected, 1 relationship selected');
    press('Enter', { shiftKey: true });
    expect(walked()).toBe(keyOf(at(accounts, 1)));
    expect(state.presentation.view.getState().selection.size).toBe(3);
  });

  it('moves to the card when the group of the walked member is collapsed, says where the member went, and steps on from the card', async () => {
    const { state, press, said, walked, renderers } = await workspace(false);
    act(() => state.presentation.select([keyOf(at(accounts, 0))]));
    press('Enter');
    expect(walked()).toBe(keyOf(at(accounts, 0)));
    act(() => state.presentation.toggleGroup('type:kind-a'));
    expect(said()).toBe(`${at(accounts, 0).display.title}, in collapsed group kind-a, 1 of 2 selected`);
    expect(renderers[0]?.scenes.at(-1)?.focused).toBe(card);
    press('Tab');
    expect(walked()).toBe(keyOf(at(devices, 0)));
  });

  it.each(['Enter', ' '])('selects the relationships of a merged line with %s, adds them with Shift, and says how many', async (key) => {
    const { state, press, said, walked } = await workspace();
    press('Enter');
    for (let step = 0; step < 3; step += 1) press('Tab');
    const line = walked();
    press(key);
    expect([...state.presentation.view.getState().selection]).toEqual([first, second].map((link) => edgeKey(link.ref)));
    expect(said()).toBe('2 relationships selected.');
    expect(walked()).toBe(line);
    act(() => state.presentation.select([keyOf(at(devices, 0)), edgeKey(first.ref)]));
    press(key, { shiftKey: true });
    expect([...state.presentation.view.getState().selection]).toEqual([keyOf(at(devices, 0)), edgeKey(first.ref), edgeKey(second.ref)]);
    expect(state.presentation.view.getState().groups[0]?.collapsed).toBe(true);
  });

  it('says in the canvas description how many selected items the cards hold', async () => {
    const { state, description } = await workspace();
    expect(description()).not.toContain('in collapsed groups');
    act(() => state.presentation.select([keyOf(at(accounts, 0)), edgeKey(inner.ref), edgeKey(first.ref), keyOf(at(devices, 0))]));
    expect(description()).toContain('; 4 selected; 2 selected in collapsed groups');
  });
});
