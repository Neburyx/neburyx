import { describe, expect, it } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { savedListPresenceOf } from './saved-list-presence.js';

const ID = '0192f000-0000-7000-8000-0000000000a1';

describe('savedListPresenceOf: whether a saved checked list is known', () => {
  it('is unknown until something says, none where a read said no, saved where a read said yes', () => {
    const presence = savedListPresenceOf(createClientState());
    expect(presence.statusOf(ID)).toBe('unknown');
    presence.fromRead(ID, false, presence.readStarted());
    expect(presence.statusOf(ID)).toBe('none');
    presence.fromRead(ID, true, presence.readStarted());
    expect(presence.statusOf(ID)).toBe('saved');
    expect(presence.held.getState().has(ID)).toBe(true);
  });

  it('goes back to unknown on a read that did not answer, after a save on this page that the read began after', () => {
    const presence = savedListPresenceOf(createClientState());
    presence.saved(ID);
    presence.fromRead(ID, undefined, presence.readStarted());
    expect(presence.statusOf(ID)).toBe('unknown');
    expect(presence.held.getState().has(ID)).toBe(false);
  });

  it('keeps a save on this page saved when a read that began before it answers no or nothing', () => {
    const presence = savedListPresenceOf(createClientState());
    const started = presence.readStarted();
    presence.saved(ID);
    presence.fromRead(ID, false, started);
    expect(presence.statusOf(ID)).toBe('saved');
    presence.fromRead(ID, undefined, started);
    expect(presence.statusOf(ID)).toBe('saved');
  });

  it('makes an investigation that was none saved after a save on this page', () => {
    const presence = savedListPresenceOf(createClientState());
    presence.fromRead(ID, false, presence.readStarted());
    presence.saved(ID);
    expect(presence.statusOf(ID)).toBe('saved');
  });
});
