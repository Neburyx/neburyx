import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { COPY_ANSWER_MS } from '../workspace/copy-button.js';
import type { MeResponse, ReadRefsRequest, ReadRefsResponse } from '@neburyx/contracts';
import type { ApiResult } from '../api/client.js';
import { answerEntity, entity, failure, inInspector, inspector, inspectorRig, profileOf, property, select } from './inspector-kit.js';
import { createClientState } from '../state/client-state.js';
import { me } from '../test-utils.js';

const written: string[] = [];

function user(refuse = false) {
  const session = userEvent.setup();
  written.length = 0;
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async (text: string) => (refuse ? Promise.reject(new Error('denied')) : void written.push(text)));
  return session;
}

async function open(properties = [property('holder', 'Jordan'), property('opened', '2024-02-06T09:00:00Z', 'dateTime'), property('note', undefined), property('phone', '+1 ••• ••• ••42', 'phone', true)]) {
  const rig = inspectorRig({ nodes: [entity('n1', properties)] });
  select(rig.state, 'n1');
  fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
  return rig;
}
const answer = (role: 'status' | 'alert'): string => [...document.querySelectorAll(`.inspector-properties .copy-answer[role="${role}"]`)].map((region) => region.textContent).join('');
const lines = (): string[] => [...document.querySelectorAll('.inspector-properties .inspector-row')].map((row) => row.querySelector('dt')?.textContent + '|' + row.querySelector('dd')?.textContent);


describe('the Properties tab', () => {
  it('lists every property of the node in order, "unavailable" for a missing value, the mask for a masked one', async () => {
    await open();
    expect(lines()).toEqual(['holder|Jordan', 'opened|6 Feb 2024, 09:00:00 UTC', 'note|unavailable', 'phone|+1 ••• ••• ••42']);
  });

  it('copies exactly the shown text of one property and says "Copied"', async () => {
    const session = user();
    await open();
    await session.click(screen.getByRole('button', { name: 'Copy opened' }));
    expect(written).toEqual(['6 Feb 2024, 09:00:00 UTC']);
    await waitFor(() => expect(answer('status')).toBe('Copied'));
  });

  it('copies a masked property as its mask and a missing one as "unavailable"', async () => {
    const session = user();
    await open();
    await session.click(screen.getByRole('button', { name: 'Copy phone' }));
    await session.click(screen.getByRole('button', { name: 'Copy note' }));
    expect(written).toEqual(['+1 ••• ••• ••42', 'unavailable']);
  });

  it('copies all as one line per property, name and shown text, in the order shown', async () => {
    const session = user();
    await open();
    await session.click(screen.getByRole('button', { name: 'Copy all properties' }));
    expect(written).toEqual(['holder: Jordan\nopened: 6 Feb 2024, 09:00:00 UTC\nnote: unavailable\nphone: +1 ••• ••• ••42']);
    await waitFor(() => expect(answer('status')).toBe('Copied'));
  });

  it('says "Could not copy" in an alert when the clipboard refuses, and changes nothing else', async () => {
    const session = user(true);
    await open();
    await session.click(screen.getByRole('button', { name: 'Copy all properties' }));
    await waitFor(() => expect(answer('alert')).toBe('Could not copy'));
    expect(lines()).toHaveLength(4);
  });

  it('says "Could not copy" when the browser has no clipboard', async () => {
    const session = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
    await open();
    await session.click(screen.getByRole('button', { name: 'Copy all properties' }));
    await waitFor(() => expect(answer('alert')).toBe('Could not copy'));
  });

  it('reaches every Copy button in order with the keyboard and runs one with Enter and Space', async () => {
    const session = user();
    await open();
    const buttons = [...document.querySelectorAll('.inspector-properties button')];
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Copy holder', 'Copy opened', 'Copy note', 'Copy phone', 'Copy ID', 'Copy all properties']);
    expect(buttons.map((button) => button.textContent)).toEqual(['', '', '', '', 'Copy ID', 'Copy all']);
    (buttons[0] as HTMLElement).focus();
    await session.keyboard('{Enter}');
    await session.keyboard(' ');
    expect(written).toEqual(['Jordan', 'Jordan']);
  });

  it('draws a row button as the copy icon alone and Copy all as the icon with its words', async () => {
    await open();
    const row = screen.getByRole('button', { name: 'Copy holder' });
    expect(row.querySelector('.icon-copy')).not.toBeNull();
    expect(row.textContent).toBe('');
    const all = screen.getByRole('button', { name: 'Copy all properties' });
    expect(all.querySelector('.icon-copy')).not.toBeNull();
    expect(all.textContent).toBe('Copy all');
  });

  it('shows the tooltip on focus and on hover, says Copied in it and swaps the icon, keeping the focus on the button', async () => {
    const session = user();
    await open();
    const row = screen.getByRole('button', { name: 'Copy holder' });
    const tip = (): Element | null => row.parentElement?.querySelector('.copy-tip') ?? null;
    expect(tip()?.hasAttribute('data-shown')).toBe(false);
    await session.hover(row);
    expect(tip()?.textContent).toBe('Copy holder');
    expect(tip()?.hasAttribute('data-shown')).toBe(true);
    await session.unhover(row);
    expect(tip()?.hasAttribute('data-shown')).toBe(false);
    act(() => row.focus());
    expect(tip()?.hasAttribute('data-shown')).toBe(true);
    await session.keyboard('{Enter}');
    await waitFor(() => expect(answer('status')).toBe('Copied'));
    expect(tip()?.textContent).toBe('Copied');
    expect(row.querySelector('.icon-check')).not.toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it('hides the tooltip on Esc without closing the inspector, and Esc with no tooltip still closes it', async () => {
    const session = user();
    await open();
    const row = screen.getByRole('button', { name: 'Copy holder' });
    act(() => row.focus());
    await session.keyboard('{Escape}');
    expect(row.parentElement?.querySelector('.copy-tip')?.hasAttribute('data-shown')).toBe(false);
    expect(screen.queryByRole('tab', { name: 'Properties' })).not.toBeNull();
    await session.keyboard('{Escape}');
    expect(screen.queryByRole('tab', { name: 'Properties' })).toBeNull();
  });

  it('says Could not copy in the tooltip when the clipboard refuses', async () => {
    const session = user(true);
    await open();
    const row = screen.getByRole('button', { name: 'Copy holder' });
    await session.click(row);
    await waitFor(() => expect(answer('alert')).toBe('Could not copy'));
    expect(row.parentElement?.querySelector('.copy-tip')?.textContent).toBe('Could not copy');
  });

  it('hides the tooltip on Esc while only hovering, with the focus elsewhere, and the inspector stays open', async () => {
    const session = user();
    await open();
    const row = screen.getByRole('button', { name: 'Copy holder' });
    await session.hover(row);
    expect(row.parentElement?.querySelector('.copy-tip')?.hasAttribute('data-shown')).toBe(true);
    await session.keyboard('{Escape}');
    expect(row.parentElement?.querySelector('.copy-tip')?.hasAttribute('data-shown')).toBe(false);
    expect(screen.queryByRole('tab', { name: 'Properties' })).not.toBeNull();
  });

  it('is the copy icon with its own name again once the answer has been shown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const session = user();
      await open();
      const row = screen.getByRole('button', { name: 'Copy holder' });
      await session.click(row);
      await waitFor(() => expect(row.querySelector('.icon-check')).not.toBeNull());
      act(() => void vi.advanceTimersByTime(COPY_ANSWER_MS));
      expect(row.querySelector('.icon-copy')).not.toBeNull();
      expect(answer('status')).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('announces Copied again on a second copy', async () => {
    const session = user();
    await open();
    const row = screen.getByRole('button', { name: 'Copy holder' });
    await session.click(row);
    await waitFor(() => expect(answer('status')).toBe('Copied'));
    const seen: string[] = [];
    const watch = new MutationObserver(() => seen.push(answer('status')));
    watch.observe(document.querySelector('.inspector-properties') as Node, { subtree: true, childList: true, characterData: true });
    await session.click(row);
    await waitFor(() => expect(answer('status')).toBe('Copied'));
    watch.disconnect();
    expect(seen).toContain('');
  });
});


describe('the masking switch in the Properties tab', () => {
  interface Read {
    readonly request: ReadRefsRequest;
    readonly answer: (result: ApiResult<ReadRefsResponse>) => void;
  }

  async function openSwitch() {
    const reads: Read[] = [];
    const plain = entity('n1', [property('holder', 'Jordan Lee', 'name'), property('status', 'open')]);
    const rig = inspectorRig({ nodes: [plain], client: { readRefs: (request) => new Promise((resolve) => void reads.push({ request, answer: resolve })) } });
    select(rig.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    return { rig, reads, plain, user: userEvent.setup() };
  }
  const maskedNode = (id: string) => ({ ...entity(id, [property('holder', 'J••• L•••', 'name', true), property('status', 'open')]), display: { title: 'J••• L•••', type: 'kind-a' } });
  const answerRead = (read: Read | undefined, nodes: ReturnType<typeof maskedNode>[]) => act(async () => read?.answer({ ok: true, value: { nodes, edges: [], missing: { entities: [], edges: [] } } }));

  it('draws the switch off, named "Mask sensitive values", with its note', async () => {
    await openSwitch();
    const control = screen.getByRole('switch', { name: 'Mask sensitive values' });
    expect(control).toHaveProperty('checked', false);
    expect(inInspector().getByText(/Fields marked pii in neburyx.yaml/)).toBeTruthy();
  });

  it('turns on with Space, reads the references of the view once with the flag, then shows the masks, copies them, and keeps the inspector and the focus', async () => {
    const { reads, user } = await openSwitch();
    const control = screen.getByRole('switch', { name: 'Mask sensitive values' });
    control.focus();
    await user.keyboard(' ');
    expect(reads).toHaveLength(1);
    expect(reads[0]?.request).toMatchObject({ mask: true, entities: [{ sourceId: 'a', entityType: 'type-a', stableId: 'n1' }], edges: [] });
    expect(inInspector().getByRole('status').textContent).toBe('Re-reading the view');
    const reading = screen.getByRole('switch', { name: 'Mask sensitive values' });
    expect(reading.getAttribute('aria-describedby')).toBe('inspector-mask-note');
    expect(document.getElementById('inspector-mask-note')).not.toBeNull();
    expect(inspector()).not.toBeNull();
    await answerRead(reads[0], [maskedNode('n1')]);
    await waitFor(() => expect(lines()).toContain('holder|J••• L•••'));
    expect(inspector()).not.toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    expect(screen.getByRole('switch', { name: 'Mask sensitive values' })).toHaveProperty('checked', true);
    const written: string[] = [];
    vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(async (text: string) => void written.push(text));
    await user.click(screen.getByRole('button', { name: 'Copy all properties' }));
    expect(written).toEqual(['holder: J••• L•••\nstatus: open']);
  });

  it('turns off the same way and shows the real values again after the read', async () => {
    const { reads, user, plain } = await openSwitch();
    await user.click(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    await answerRead(reads[0], [maskedNode('n1')]);
    await waitFor(() => expect(lines()).toContain('holder|J••• L•••'));
    await user.click(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    expect(reads[1]?.request.mask).toBeUndefined();
    await act(async () => reads[1]?.answer({ ok: true, value: { nodes: [plain], edges: [], missing: { entities: [], edges: [] } } }));
    await waitFor(() => expect(lines()).toContain('holder|Jordan Lee'));
  });

  it('shows the failure with Try again and nothing of either setting while the read failed, and reads again on Try again', async () => {
    const { reads, user, rig } = await openSwitch();
    await user.click(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    await act(async () => reads[0]?.answer({ ok: false, failure: failure('RATE_LIMITED', true) }));
    expect(inInspector().getByRole('alert').textContent).toBe('Too many requests. Try again in a moment. · trace tr-1');
    expect(lines()).toEqual([]);
    expect(rig.state.loadedGraph().nodes).toEqual([]);
    await user.click(inInspector().getByRole('button', { name: 'Try again' }));
    expect(reads).toHaveLength(2);
    expect(reads[1]?.request.mask).toBe(true);
    await answerRead(reads[1], [maskedNode('n1')]);
    await waitFor(() => expect(lines()).toContain('holder|J••• L•••'));
  });

  const openWith = async (properties: ReturnType<typeof property>[], person: MeResponse = me()) => {
    const reads: Read[] = [];
    const rig = inspectorRig({ nodes: [entity('n1', properties)], client: { getMe: async () => ({ ok: true, value: person }), readRefs: (asked) => new Promise((resolve) => void reads.push({ request: asked, answer: resolve })) } });
    await act(async () => select(rig.state, 'n1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    return { rig, reads };
  };
  const theSwitch = () => screen.getByRole('switch', { name: 'Mask sensitive values' });
  const viewer = me({ principal: { ...me().principal, role: 'viewer' }, capabilities: ['explore'] });

  const governed = me({ sources: [{ sourceId: 'a', viewSensitive: true, maskedByPolicy: true, canReveal: true, synthetic: true }] });

  it('offers nothing that would unmask a source a policy masks while the record is read again', async () => {
    let reading = false;
    const reads: Read[] = [];
    const state = createClientState();
    state.setMaskRules(new Map([['a', 'revealable']]));
    const rig = inspectorRig({
      state,
      nodes: [entity('n1', [{ ...property('phone', '+1 ••••••45', 'phone', true), maskedBy: 'request' as const }])],
      client: { getMe: () => (reading ? new Promise(() => undefined) : Promise.resolve({ ok: true, value: governed })), readRefs: (asked) => new Promise((resolve) => void reads.push({ request: asked, answer: resolve })) },
    });
    await act(async () => select(rig.state, 'n1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    await waitFor(() => expect(theSwitch().getAttribute('aria-disabled')).toBeNull());
    reading = true;
    await act(async () => rig.shell.getState().reloadMe());
    await waitFor(() => expect(theSwitch().getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(theSwitch());
    expect(rig.state.mask.getState()).toBe(true);
  });

  const source = { sourceId: 'a', viewSensitive: true, maskedByPolicy: true, canReveal: true, synthetic: true };
  const GRANT_NOTE = 'You can show sensitive values because your grant allows it. Every reveal is recorded in the audit log.';
  const OFFERS = /can show sensitive|grant allows|turning masking off/;

  /** A person who may reveal the source, shown it masked, the tab open. */
  async function openRevealable() {
    const reads: Read[] = [];
    const reveals: (string | undefined)[] = [];
    const state = createClientState();
    state.setMaskRules(new Map([['a', 'revealable']]));
    const masked = { ...property('holder', 'J••• L•••', 'name', true), maskedBy: 'request' as const };
    const rig = inspectorRig({ state, nodes: [entity('n1', [masked])], client: { getMe: async () => ({ ok: true, value: me({ sources: [source] }) }), readRefs: (asked, _signal, reveal) => (reveals.push(reveal), new Promise((resolve) => void reads.push({ request: asked, answer: resolve }))) } });
    await act(async () => select(rig.state, 'n1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    await waitFor(() => expect(theSwitch().getAttribute('aria-disabled')).toBeNull());
    return { rig, reads, reveals, user: userEvent.setup() };
  }
  const shownNode = () => ({ ...entity('n1', [property('holder', 'Jordan Lee', 'name')]), display: { title: 'Jordan Lee', type: 'kind-a' } });

  it('lets a grant holder turn masking off from the keyboard, says why it may, and shows the values only once the read answered', async () => {
    const { reads, user } = await openRevealable();
    expect(theSwitch()).toHaveProperty('checked', true);
    expect(inInspector().getByText(GRANT_NOTE)).toBeTruthy();
    theSwitch().focus();
    await user.keyboard(' ');
    expect(reads[0]?.request.mask).toBeUndefined();
    expect(lines().join()).not.toContain('Jordan Lee');
    expect(inInspector().queryByText('Off · your grant allows it')).toBeNull();
    await answerRead(reads[0], [shownNode()]);
    await waitFor(() => expect(lines()).toContain('holder|Jordan Lee'));
    expect(theSwitch()).toHaveProperty('checked', false);
    expect(theSwitch().closest('label')?.getAttribute('data-by-grant')).toBe('true');
    expect(inInspector().getByText('Off · your grant allows it')).toBeTruthy();
    expect(inInspector().getByText(GRANT_NOTE)).toBeTruthy();
    expect(theSwitch().getAttribute('aria-describedby')).toBe('inspector-mask-caption inspector-mask-note');
    expect(document.activeElement).toBe(theSwitch());
  });

  it('keeps the turn of a reveal through a failed read and Try again, and drops the values the moment masking is turned on', async () => {
    const { rig, reads, reveals, user } = await openRevealable();
    await user.click(theSwitch());
    const [turn] = reveals;
    expect(turn).toBeDefined();
    await act(async () => reads[0]?.answer({ ok: false, failure: failure('RATE_LIMITED', true) }));
    expect(inInspector().queryByText('Off · your grant allows it')).toBeNull();
    // the masked view is still there
    expect([theSwitch().getAttribute('aria-checked') ?? (theSwitch() as HTMLInputElement).checked, rig.state.loadedGraph().nodes.length, lines()]).toEqual([true, 1, ['holder|J••• L•••']]);
    await user.click(inInspector().getByRole('button', { name: 'Try again' }));
    expect(reveals[1]).toBe(turn);
    // the view keeps what it is made of, so it is read again as it was
    expect(reads[1]?.request.entities).toEqual(reads[0]?.request.entities);
    expect(reads[1]?.request.entities?.length).toBe(1);
    await answerRead(reads[1], [shownNode()]);
    await waitFor(() => expect(lines()).toContain('holder|Jordan Lee'));
    expect(rig.state.revealOf('a')).toBe(turn);

    await user.click(theSwitch());
    expect(rig.state.loadedGraph().nodes).toEqual([]);
    expect(rig.state.revealOf('a')).toBeUndefined();
    expect(reads[2]?.request.mask).toBe(true);
  });

  it.each([
    ['a role without the grant', { ...source, viewSensitive: false, canReveal: false }, ['explore'] as const, /^Your role cannot view sensitive properties/],
    ['an administrator without the grant of this source', { ...source, viewSensitive: false, canReveal: false }, ['explore', 'viewSensitive'] as const, /^You cannot view sensitive properties of this source/],
    ['a holder of the grant who cannot turn masking off', { ...source, canReveal: false }, ['explore', 'viewSensitive'] as const, /^Your organization’s policy masks these fields\. You cannot turn this off\.$/],
    ['an Investigator with the grant of this source who cannot turn masking off', { ...source, canReveal: false }, ['explore'] as const, /^Your organization’s policy masks these fields\. You cannot turn this off\.$/],
  ])('says nothing of turning masking off to %s', async (_name, held, capabilities, note) => {
    const state = createClientState();
    state.setMaskRules(new Map([['a', 'locked']]));
    const person = me({ capabilities: [...capabilities], sources: [held] });
    inspectorRig({ state, nodes: [entity('n1', [property('holder', 'J••• L•••', 'name', true)])], client: { getMe: async () => ({ ok: true, value: person }) } });
    await act(async () => select(state, 'n1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    await waitFor(() => expect(inInspector().getByText(note)).toBeTruthy());
    expect(theSwitch().getAttribute('aria-disabled')).toBe('true');
    expect(inInspector().queryByText(OFFERS)).toBeNull();
  });

  it('does not put the refusal down to the role of an investigator who holds the grant of another source', async () => {
    const state = createClientState();
    state.setMaskRules(new Map([['a', 'locked']]));
    const person = me({ capabilities: ['explore'], sources: [{ ...source, viewSensitive: false, canReveal: false }, { ...source, sourceId: 'b' }] });
    inspectorRig({ state, nodes: [entity('n1', [property('holder', 'J••• L•••', 'name', true)])], client: { getMe: async () => ({ ok: true, value: person }) } });
    await act(async () => select(state, 'n1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    await waitFor(() => expect(inInspector().getByText(/^You cannot view sensitive properties of this source/)).toBeTruthy());
    expect(inInspector().getByText('Locked by policy')).toBeTruthy();
  });

  it('is not locked by a property masked by the request', async () => {
    const { rig, reads } = await openWith([{ ...property('phone', '+1 ••••••45', 'phone', true), maskedBy: 'request' as const }]);
    expect(theSwitch().getAttribute('aria-disabled')).toBeNull();
    expect(rig.state.maskLocked.getState()).toBe(false);
    expect(reads).toEqual([]);
  });

  it('is locked and on for a property masked by a policy, reads the view again as masked and cannot be turned off', async () => {
    const { rig, reads } = await openWith([{ ...property('phone', '+1 ••••••45', 'phone', true), maskedBy: 'policy' as const }], viewer);
    await waitFor(() => expect(reads).toHaveLength(1));
    expect(reads[0]?.request.mask).toBe(true);
    expect([rig.state.mask.getState(), rig.state.maskLocked.getState()]).toEqual([true, true]);
    await answerRead(reads[0], [maskedNode('n1')]);
    await waitFor(() => expect(theSwitch()).toHaveProperty('disabled', false));
    expect(theSwitch()).toHaveProperty('checked', true);
    expect(theSwitch().getAttribute('aria-disabled')).toBe('true');
    expect(inInspector().getByText('Locked by policy · Viewer role')).toBeTruthy();
    expect(inInspector().getByText(/Your role cannot view sensitive properties/)).toBeTruthy();
    theSwitch().focus();
    expect(document.activeElement).toBe(theSwitch());
    await userEvent.setup().keyboard(' ');
    await userEvent.setup().click(theSwitch());
    expect(reads).toHaveLength(1);
    expect(rig.state.mask.getState()).toBe(true);
  });

  it('keeps the grant note, and names no role, for a person who may see sensitive values', async () => {
    const { reads } = await openWith([{ ...property('phone', '+1 ••••••45', 'phone', true), maskedBy: 'policy' as const }]);
    await waitFor(() => expect(reads).toHaveLength(1));
    await answerRead(reads[0], [maskedNode('n1')]);
    expect(inInspector().getByText('Locked by policy')).toBeTruthy();
    expect(inInspector().queryByText(/Your role cannot view sensitive properties/)).toBeNull();
  });

  it('does not offer to turn masking off before the person has been answered for', async () => {
    const reads: Read[] = [];
    const state = createClientState();
    state.setMask(true);
    const rig = inspectorRig({ state, nodes: [entity('n1', [property('holder', 'J••• L•••', 'name', true)])], client: { getMe: () => new Promise(() => undefined), readRefs: (asked) => new Promise((resolve) => void reads.push({ request: asked, answer: resolve })) } });
    await act(async () => select(rig.state, 'n1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(theSwitch().getAttribute('aria-disabled')).toBe('true');
    await userEvent.setup().click(theSwitch());
    expect(rig.state.mask.getState()).toBe(true);
    expect(reads).toEqual([]);
  });

  const failed = { ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } };

  it('does not offer to turn masking off where the record of the person could not be read', async () => {
    const reads: Read[] = [];
    const state = createClientState();
    state.setMask(true);
    const rig = inspectorRig({ state, nodes: [entity('n1', [property('holder', 'J••• L•••', 'name', true)])], client: { getMe: async () => failed, readRefs: (asked) => new Promise((resolve) => void reads.push({ request: asked, answer: resolve })) } });
    await act(async () => select(rig.state, 'n1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    await waitFor(() => expect(rig.shell.getState().me.phase).not.toBe('loading'));
    expect(theSwitch().getAttribute('aria-disabled')).toBe('true');
    await userEvent.setup().click(theSwitch());
    expect(rig.state.mask.getState()).toBe(true);
    expect(reads).toEqual([]);
  });

  it('stays held on a source a policy masks where reading the record again fails', async () => {
    let down = false;
    const reads: Read[] = [];
    const state = createClientState();
    state.setMaskRules(new Map([['a', 'revealable']]));
    const rig = inspectorRig({
      state,
      nodes: [entity('n1', [{ ...property('phone', '+1 ••••••45', 'phone', true), maskedBy: 'request' as const }])],
      client: { getMe: async () => (down ? failed : { ok: true, value: governed }), readRefs: (asked) => new Promise((resolve) => void reads.push({ request: asked, answer: resolve })) },
    });
    await act(async () => select(rig.state, 'n1'));
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    await waitFor(() => expect(theSwitch().getAttribute('aria-disabled')).toBeNull());
    down = true;
    await act(async () => rig.shell.getState().reloadMe());
    await waitFor(() => expect(theSwitch().getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(theSwitch());
    expect(rig.state.mask.getState()).toBe(true);
    expect(reads).toEqual([]);
  });

  it('stays locked when the read after a turn of the switch returns a property masked by a policy', async () => {
    const { reads, user } = await openSwitch();
    await user.click(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    const policy = { ...entity('n1', [{ ...property('holder', 'J••• L•••', 'name', true), maskedBy: 'policy' as const }]), display: { title: 'J••• L•••', type: 'kind-a' } };
    await answerRead(reads[0], [policy]);
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Mask sensitive values' }).getAttribute('aria-disabled')).toBe('true'));
  });

  it('says how many fields the mapping marks sensitive for the types in the view, once per type, in both states and for none, and says nothing while the read runs', async () => {
    const base = profileOf();
    const withPii = (pii: readonly string[]) => ({ ...base, entityTypes: base.entityTypes.map((entry) => ({ ...entry, pii: [...pii] })) });
    const reads: Read[] = [];
    const rig = inspectorRig({ nodes: [entity('n1', [property('holder', 'Jordan Lee', 'name')]), entity('n2')], profile: withPii(['holder', 'phone']), client: { readRefs: (asked) => new Promise((resolve) => void reads.push({ request: asked, answer: resolve })) } });
    select(rig.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(inInspector().getByText('2 sensitive fields are shown')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    expect(screen.getByRole('switch', { name: 'Mask sensitive values' })).toHaveProperty('disabled', true);
    expect(inInspector().queryByText(/sensitive fields are shown|fields masked/)).toBeNull();
    await act(async () => reads[0]?.answer({ ok: true, value: { nodes: [maskedNode('n1'), maskedNode('n2')], edges: [], missing: { entities: [], edges: [] } } }));
    await waitFor(() => expect(inInspector().getByText('2 fields masked in this view')).toBeTruthy());
    expect(screen.getByRole('switch', { name: 'Mask sensitive values' })).toHaveProperty('disabled', false);
  });

  it.each([
    [['holder'], 'off', '1 sensitive field is shown'],
    [[], 'off', '0 sensitive fields are shown'],
  ])('reads "%s" fields as "%s" in the caption', (pii, _state, caption) => {
    const base = profileOf();
    const rig = inspectorRig({ nodes: [entity('n1')], profile: { ...base, entityTypes: base.entityTypes.map((entry) => ({ ...entry, pii: [...pii] })) } });
    select(rig.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(inInspector().getByText(caption)).toBeTruthy();
  });

  it('shows the masks the server returned for every class and a masked inspector title', async () => {
    const properties = [property('holder', 'I••• L•••', 'name', true), property('email', 'j•••@•••', 'email', true), property('phone', '+1 ••••••45', 'phone', true), property('born', '••••••', 'date', true), property('note', '••••••', 'text', true)];
    const rig = inspectorRig({ nodes: [{ ...entity('n1', properties), display: { title: 'I••• L•••', type: 'kind-a' } }] });
    select(rig.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(lines()).toEqual(['holder|I••• L•••', 'email|j•••@•••', 'phone|+1 ••••••45', 'born|••••••', 'note|••••••']);
    expect(inInspector().getByRole('heading', { name: 'I••• L•••' })).toBeTruthy();
  });

  it('is locked by a property masked by a policy in the entity the inspector shows, though the loaded graph holds none', async () => {
    const rig = inspectorRig({ nodes: [entity('n1', [property('holder', 'Jordan Lee', 'name')])] });
    select(rig.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(screen.getByRole('switch', { name: 'Mask sensitive values' }).getAttribute('aria-disabled')).toBeNull();
    await answerEntity(rig.entityReads[0], entity('n1', [{ ...property('holder', 'J••• L•••', 'name', true), maskedBy: 'policy' as const }]));
    expect(screen.getByRole('switch', { name: 'Mask sensitive values' }).getAttribute('aria-disabled')).toBe('true');
  });

  it('says nothing of a count while the profile is not known, and "0 sensitive fields are shown" only when it is known to hold none', () => {
    const unknown = inspectorRig({ nodes: [entity('n1')], profile: undefined });
    select(unknown.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(inInspector().queryByText(/sensitive field/)).toBeNull();
    cleanup();
    const known = inspectorRig({ nodes: [entity('n1')] });
    select(known.state, 'n1');
    fireEvent.click(screen.getByRole('tab', { name: 'Properties' }));
    expect(inInspector().getByText('0 sensitive fields are shown')).toBeTruthy();
  });

  it.each(['reading', 'failed'])('closes with the close button and with Esc while the view is %s, and the focus goes to the canvas', async (phase) => {
    const { reads, user } = await openSwitch();
    await user.click(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    if (phase === 'failed') await act(async () => reads[0]?.answer({ ok: false, failure: failure('SOURCE_UNAVAILABLE', false) }));
    await user.click(inInspector().getByRole('button', { name: 'Close inspector' }));
    expect(inspector()).toBeNull();
    expect(document.activeElement?.classList.contains('graph-canvas')).toBe(true);
    cleanup();
    const again = await openSwitch();
    await again.user.click(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    if (phase === 'failed') await act(async () => again.reads[0]?.answer({ ok: false, failure: failure('SOURCE_UNAVAILABLE', false) }));
    fireEvent.keyDown(inInspector().getByRole('button', { name: 'Close inspector' }), { key: 'Escape' });
    expect(inspector()).toBeNull();
    expect(document.activeElement?.classList.contains('graph-canvas')).toBe(true);
  });

  it('offers Try again for a failure that says it cannot be tried again', async () => {
    const { reads, user } = await openSwitch();
    await user.click(screen.getByRole('switch', { name: 'Mask sensitive values' }));
    await act(async () => reads[0]?.answer({ ok: false, failure: failure('SOURCE_UNAVAILABLE', false) }));
    expect(inInspector().getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
