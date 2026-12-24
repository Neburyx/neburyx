import { describe, expect, it, vi } from 'vitest';
import type { ApiResult, SignOutAnswer } from '../api/client.js';
import type { DraftStatus, DraftSync } from '../draft/draft-sync.js';
import { createStore } from '../state/store.js';
import { me } from '../test-utils.js';
import { endSession, signOutHere } from './sign-out.js';
import type { MeResponse } from '@neburyx/contracts';

const PERSON = me().principal.id;
const SAME: ApiResult<MeResponse> = { ok: true, value: me() };
const OTHER: ApiResult<MeResponse> = { ok: true, value: me({ principal: { id: '0198c0de-0000-7000-8000-00000000000b', displayName: 'Bea', role: 'viewer' } }) };
const NO_ONE: ApiResult<MeResponse> = { ok: false, failure: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.', retryable: false, traceId: 't' } };
const UNREAD: ApiResult<MeResponse> = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };

function server(answers: readonly SignOutAnswer[], who: ApiResult<MeResponse> = SAME) {
  let at = 0;
  return { signOut: vi.fn(async () => answers[at++] ?? 'failed'), getMe: vi.fn(async () => who) };
}

describe('ending the session on the server', () => {
  it('asks once where the server ended it, and reads nothing', async () => {
    const api = server(['ended']);
    expect(await endSession(api, PERSON)).toBe('out');
    expect([api.signOut.mock.calls.length, api.getMe.mock.calls.length]).toEqual([1, 0]);
  });

  it('keeps the person signed in where the call failed, without a second try', async () => {
    const api = server(['failed']);
    expect(await endSession(api, PERSON)).toBe('stayed');
    expect(api.signOut).toHaveBeenCalledTimes(1);
  });

  it.each(['no-session', 'refused'] as const)('after %s goes on as signed out where /v1/me finds no one', async (answer) => {
    const api = server([answer], NO_ONE);
    expect(await endSession(api, PERSON)).toBe('out');
    expect(api.signOut).toHaveBeenCalledTimes(1);
  });

  it.each(['no-session', 'refused'] as const)('after %s sends once more for the same person, whose token was replaced', async (answer) => {
    const api = server([answer, 'ended']);
    expect(await endSession(api, PERSON)).toBe('out');
    expect(api.signOut).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['no-session', 'out'],
    ['refused', 'stayed'],
    ['failed', 'stayed'],
  ] as const)('takes %s for the second answer as %s, with no third try', async (second, outcome) => {
    const api = server(['refused', second, 'ended']);
    expect(await endSession(api, PERSON)).toBe(outcome);
    expect(api.signOut).toHaveBeenCalledTimes(2);
  });

  it('leaves the session of another person alone', async () => {
    const api = server(['refused'], OTHER);
    expect(await endSession(api, PERSON)).toBe('other-person');
    expect(api.signOut).toHaveBeenCalledTimes(1);
  });

  it('keeps the person signed in where who is signed in cannot be read', async () => {
    const api = server(['no-session'], UNREAD);
    expect(await endSession(api, PERSON)).toBe('stayed');
    expect(api.signOut).toHaveBeenCalledTimes(1);
  });
});

function draftOf(outcomes: readonly ('held' | 'failed' | 'conflict' | 'none')[], status: DraftStatus = { kind: 'idle' }, unsaved = false) {
  const release = vi.fn();
  let at = 0;
  const hold = vi.fn(async () => {
    const kind = outcomes[Math.min(at++, outcomes.length - 1)] ?? 'none';
    return kind === 'held' ? { kind, hold: { id: 'i', version: 1, release, conflict: () => undefined } } : { kind };
  });
  // the parts of the draft a sign-out uses
  const written = createStore<DraftStatus>(status);
  const dropUnsaved = vi.fn();
  const draft = { hold, status: written, cleared: createStore(0), holdsUnsaved: () => unsaved, dropUnsaved } as unknown as DraftSync;
  return { draft, hold, release, written, dropUnsaved };
}

function attempt(draft: DraftSync, api = server(['ended']), atProvider = false, signInPath?: string) {
  const leave = vi.fn();
  const tell = vi.fn();
  return { api, leave, tell, result: signOutHere({ client: api, draft, principalId: PERSON, atProvider, ...(signInPath === undefined ? {} : { signInPath }), channel: { tell }, leave }) };
}

describe('signing out here', () => {
  it('writes the draft first, then ends the session, tells the other tabs and leaves for sign-in', async () => {
    const order: string[] = [];
    const { draft, hold } = draftOf(['held']);
    hold.mockImplementationOnce(async () => (order.push('draft'), { kind: 'none' }));
    const api = server(['ended']);
    api.signOut.mockImplementationOnce(async () => (order.push('logout'), 'ended'));
    const { leave, tell, result } = attempt(draft, api);
    expect(await result).toBe('left');
    expect(order).toEqual(['draft', 'logout']);
    expect(tell).toHaveBeenCalledWith({ kind: 'signed-out' });
    expect(leave).toHaveBeenCalledWith('/signin');
  });

  it('leaves for the sign-in address it is given, and never for the identity provider, where the person has none', async () => {
    const { draft } = draftOf(['none']);
    const { leave, tell, result } = attempt(draft, server(['ended']), false, '/signin/local');
    expect(await result).toBe('left');
    expect(tell).toHaveBeenCalledWith({ kind: 'signed-out' });
    expect(leave).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledWith('/signin/local');
  });

  it.each([
    ['ended', SAME, '/v1/auth/oidc/logout'],
    ['refused', OTHER, '/'],
  ] as const)('goes on to the identity provider only when its own session is what ended (%s)', async (answer, who, to) => {
    const { draft } = draftOf(['none']);
    const { leave, result } = attempt(draft, server([answer], who), true);
    expect(await result).toBe('left');
    expect(leave).toHaveBeenCalledWith(to);
  });

  it('stays where work is held only here for an investigation that is not on screen, and drops it when asked again', async () => {
    const { draft, dropUnsaved } = draftOf(['none'], { kind: 'idle' }, true);
    const first = attempt(draft);
    expect(await first.result).toBe('unsaved');
    expect(first.api.signOut).not.toHaveBeenCalled();
    expect(dropUnsaved).not.toHaveBeenCalled();
    const second = attempt(draft);
    expect(await second.result).toBe('left');
    expect(dropUnsaved).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['failed', [false, false, true]],
    ['conflict', [false, false]],
  ] as const)('stays where the draft answers %s, and drops only what still cannot be written when asked again', async (outcome, discards) => {
    const { draft, hold } = draftOf([outcome]);
    const first = attempt(draft);
    expect(await first.result).toBe('unsaved');
    expect(first.api.signOut).not.toHaveBeenCalled();
    expect(first.leave).not.toHaveBeenCalled();
    const second = attempt(draft);
    expect(await second.result).toBe('left');
    expect(hold.mock.calls).toEqual(discards.map((discardPending) => [{ discardPending }]));
  });

  it('tells again of changes that cannot be saved once the draft was written in between', async () => {
    const { draft, hold, written } = draftOf(['failed']);
    written.setState({ kind: 'failing', stalled: false });
    expect(await attempt(draft).result).toBe('unsaved');
    written.setState({ kind: 'idle' });
    written.setState({ kind: 'failing', stalled: false });
    const again = attempt(draft);
    expect(await again.result).toBe('unsaved');
    expect(again.api.signOut).not.toHaveBeenCalled();
    expect(hold.mock.calls).toEqual([[{ discardPending: false }], [{ discardPending: false }]]);
  });

  it.each(['failing', 'conflict'] as const)('stays where the draft is %s though nothing is left to write', async (kind) => {
    const status: DraftStatus = kind === 'failing' ? { kind, stalled: false } : { kind };
    const { draft, release } = draftOf(['held'], status);
    const { api, result } = attempt(draft);
    expect(await result).toBe('unsaved');
    expect(release).toHaveBeenCalled();
    expect(api.signOut).not.toHaveBeenCalled();
  });

  it('lets autosave go on where the sign-out failed, and leaves nothing', async () => {
    const { draft, release } = draftOf(['held']);
    const { leave, tell, result } = attempt(draft, server(['failed']));
    expect(await result).toBe('failed');
    expect(release).toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();
    expect(tell).not.toHaveBeenCalled();
  });

  it('loads afresh at the start where the session is another person’s, and tells no one of a sign-out', async () => {
    const { draft } = draftOf(['none']);
    const { leave, tell, result } = attempt(draft, server(['refused'], OTHER));
    expect(await result).toBe('left');
    expect(leave).toHaveBeenCalledWith('/');
    expect(tell).not.toHaveBeenCalled();
  });
});
