import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { MAX_LINK_ADDRESS_LENGTH, type LinkCheckRequest, type LinkOutcome, type OpenInvestigationRequest } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { me, renderApp } from '../test-utils.js';
import { deepLinkPath, readDeepLink, type DeepLink } from './deep-link.js';
import { LINK_FAILED_TITLE, LINK_GO_HOME, LINK_MALFORMED_TITLE, LINK_NOT_FOUND_TITLE, LINK_REFUSED, TRY_AGAIN } from './messages.js';
import { INVESTIGATION_A, investigationOf, knowing, nodeOf, openedOf } from './test-data.js';

const ORIGIN = 'http://localhost';
const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1', { caseRef: 'CASE-1' }), node: nodeOf('source-a', 'kind-a', 'A-1') };
const SIGNED: DeepLink = { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1', caseRef: 'CASE-1', expires: '2000000000', signature: 'a'.repeat(43) };
const unsigned: DeepLink = { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' };

const failure = (code: ApiFailure['code']): { ok: false; failure: ApiFailure } => ({ ok: false, failure: { code, message: 'x', retryable: false, traceId: 'tr-1' } as ApiFailure });
const answered = (outcome: LinkOutcome) => ({ ok: true, value: { outcome } }) as const;

/** A person who signed in, with a server that answers each check as `verify` says. */
function signedIn(verify: (request: LinkCheckRequest, signal: AbortSignal | undefined) => ReturnType<ApiClient['verifyLink']>) {
  const checks: LinkCheckRequest[] = [];
  const opens: OpenInvestigationRequest[] = [];
  const parts = knowing([A], {
    getMe: async () => ({ ok: true, value: me({ identityMode: 'sso' }) }),
    verifyLink: (request, signal) => (checks.push(request), verify(request, signal)),
    openInvestigation: async (request) => (opens.push(request), { ok: true, value: openedOf(A.investigation, A.node, true) }),
  });
  return { ...parts, checks, opens };
}

describe('reading a signed link', () => {
  const read = (path: string) => readDeepLink(path, ORIGIN);

  it('takes the case reference, the expiry and the signature in any order, percent-decoded once and with a plus kept', () => {
    expect(read('/source-a/entity/kind-a/A-1?signature=abc&expires=12&caseRef=a%2Bb+c%2541')).toEqual({ ok: true, link: { ...unsigned, caseRef: 'a+b+c%41', expires: '12', signature: 'abc' } });
  });

  it('reads back what it writes, so a link and its path are one', () => {
    expect(read(deepLinkPath(SIGNED))).toEqual({ ok: true, link: SIGNED });
  });

  it('refuses a repeated, unknown, empty or oversized parameter', () => {
    const base = '/source-a/entity/kind-a/A-1?';
    for (const query of ['expires=1&expires=2', 'signature=a&signature=a', 'other=1', 'expires=', 'signature=', 'caseRef=', `expires=${'1'.repeat(17)}`, `signature=${'a'.repeat(65)}`, 'expires', 'expires=1&', 'caseRef=%E0%A4%A']) {
      expect(read(base + query), query).toEqual({ ok: false, reason: 'damaged', path: base + query });
    }
  });

  it('refuses an address over the limit before decoding it, and a source ID over 64 characters', () => {
    const path = '/source-a/entity/kind-a/A-1';
    expect(read(`${path}${' '.repeat(3)}`).ok).toBe(true);
    expect(read(`${path}?caseRef=${'%20'.repeat(Math.ceil(MAX_LINK_ADDRESS_LENGTH / 3))}`)).toEqual({ ok: false, reason: 'malformed' });
    expect(read(`/${'s'.repeat(64)}/entity/kind-a/A-1`).ok).toBe(true);
    expect(read(`/${'s'.repeat(65)}/entity/kind-a/A-1`)).toMatchObject({ ok: false, reason: 'damaged' });
  });
});

describe('following a link where people sign in', () => {
  it('sends the signed parts to the check, opens with exactly those values and keeps no signature in the address', async () => {
    const { client, checks, opens } = signedIn(async () => answered('accepted'));
    const view = renderApp(deepLinkPath(SIGNED), client);
    expect(await screen.findByRole('heading', { name: 'kind-a A-1', level: 1 })).toBeTruthy();
    expect(checks).toEqual([SIGNED]);
    expect(opens).toEqual([{ sourceId: 'source-a', entity: { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' }, caseRef: 'CASE-1', mask: false }]);
    const { pathname, search } = view.router.state.location;
    expect([pathname, search]).toEqual([`/explore/${INVESTIGATION_A}`, '']);
    expect(view.router.state.historyAction).toBe('REPLACE');
  });

  it('sends nothing of a link with no signature to the check, and opens it', async () => {
    const { client, checks, opens } = signedIn(async () => answered('accepted'));
    renderApp(deepLinkPath({ ...unsigned, caseRef: 'line one\nline two' }), client);
    await screen.findByRole('heading', { name: 'kind-a A-1', level: 1 });
    expect(checks).toEqual([{}]);
    expect(opens.map((request) => request.caseRef)).toEqual(['line one\nline two']);
  });

  it('asks no check where nobody signs in', async () => {
    let asked = 0;
    const { client } = knowing([A], { verifyLink: async () => ((asked += 1), answered('not-valid')), openInvestigation: async () => ({ ok: true, value: openedOf(A.investigation, A.node, true) }) });
    renderApp(deepLinkPath(unsigned), client);
    await screen.findByRole('heading', { name: 'kind-a A-1', level: 1 });
    expect(asked).toBe(0);
  });

  it('opens an unsigned link whose case reference reads like a signing parameter, where nobody signs in', async () => {
    const opens: OpenInvestigationRequest[] = [];
    const { client } = knowing([A], { openInvestigation: async (request) => (opens.push(request), { ok: true, value: openedOf(A.investigation, A.node, true) }) });
    renderApp('/source-a/entity/kind-a/A-1?caseRef=REF?signature=notes', client);
    await screen.findByRole('heading', { name: 'kind-a A-1', level: 1 });
    expect(opens.map((request) => request.caseRef)).toEqual(['REF?signature=notes']);
  });

  it.each(['expired', 'not-valid'] as const)('shows the %s page, its heading focused, and asks for no investigation', async (outcome) => {
    const { client, opens, calls } = signedIn(async () => answered(outcome));
    renderApp(deepLinkPath(SIGNED), client);
    const heading = await screen.findByRole('heading', { name: LINK_REFUSED[outcome].title, level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByText(LINK_REFUSED[outcome].text)).toBeTruthy();
    expect(opens).toEqual([]);
    expect(calls.getEntity).toEqual([]);
  });

  it('shows the not-valid page for a link the server finds outside its request', async () => {
    const { client, opens } = signedIn(async () => failure('INVALID_REQUEST'));
    renderApp(deepLinkPath(SIGNED), client);
    await screen.findByRole('heading', { name: LINK_REFUSED['not-valid'].title, level: 1 });
    expect(opens).toEqual([]);
  });

  it('opens nothing when the check fails, and checks again on Try again', async () => {
    let tries = 0;
    const { client, checks, opens } = signedIn(async () => ((tries += 1) === 1 ? failure('UNEXPECTED_FAILURE') : answered('accepted')));
    renderApp(deepLinkPath(SIGNED), client);
    await screen.findByRole('heading', { name: LINK_FAILED_TITLE, level: 1 });
    expect(opens).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: TRY_AGAIN }));
    await screen.findByRole('heading', { name: 'kind-a A-1', level: 1 });
    expect(checks).toEqual([SIGNED, SIGNED]);
    expect(opens).toHaveLength(1);
  });

  it.each([
    ['its expiry', { expires: '2000000001' }],
    ['its signature', { signature: 'b'.repeat(43) }],
  ])('cancels the running check when another link follows that differs only in %s, and applies no late answer', async (_name, change) => {
    const signals: AbortSignal[] = [];
    let release = (_outcome: LinkOutcome): void => {};
    const { client, checks, opens } = signedIn((_request, signal) => {
      if (signal !== undefined) signals.push(signal);
      if (signals.length > 1) return Promise.resolve(answered('not-valid'));
      return new Promise((resolve) => (release = (outcome) => resolve(answered(outcome))));
    });
    const view = renderApp(deepLinkPath(SIGNED), client);
    await waitFor(() => expect(checks).toHaveLength(1));
    await act(async () => view.router.navigate(deepLinkPath({ ...SIGNED, ...change })));
    await screen.findByRole('heading', { name: LINK_REFUSED['not-valid'].title, level: 1 });
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => release('accepted'));
    expect(checks).toHaveLength(2);
    expect(opens).toEqual([]);
  });

  it('cancels the check when the page is left, and opens nothing on a late answer', async () => {
    let signal: AbortSignal | undefined;
    let release = (): void => {};
    const { client, opens } = signedIn((_request, given) => {
      signal = given;
      return new Promise((resolve) => (release = () => resolve(answered('accepted'))));
    });
    const view = renderApp(deepLinkPath(SIGNED), client);
    await waitFor(() => expect(signal).toBeDefined());
    await act(async () => view.router.navigate('/sources'));
    await act(async () => release());
    expect(signal?.aborted).toBe(true);
    expect(opens).toEqual([]);
  });
});

describe('what an open depends on', () => {
  it('starts the check and the open again when masking changes during the check, and applies only the second', async () => {
    const releases: (() => void)[] = [];
    const signals: AbortSignal[] = [];
    const { client, opens } = signedIn((_request, signal) => {
      if (signal !== undefined) signals.push(signal);
      return new Promise((resolve) => releases.push(() => resolve(answered('accepted'))));
    });
    const view = renderApp(deepLinkPath(SIGNED), client);
    await waitFor(() => expect(releases).toHaveLength(1));
    act(() => view.state.setMask(true));
    await waitFor(() => expect(releases).toHaveLength(2));
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => releases[0]?.());
    expect(opens).toEqual([]);
    await act(async () => releases[1]?.());
    await screen.findByRole('heading', { name: 'kind-a A-1', level: 1 });
    expect(opens.map((request) => request.mask)).toEqual([true]);
  });

  it('cancels the open that is running when masking changes, and shows nothing of its late answer', async () => {
    const releases: (() => void)[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const { client } = knowing([A], {
      getMe: async () => ({ ok: true, value: me({ identityMode: 'sso' }) }),
      verifyLink: async () => answered('accepted'),
      openInvestigation: (_request, signal) => (signals.push(signal), new Promise((resolve) => releases.push(() => resolve({ ok: true, value: openedOf(A.investigation, A.node, true) })))),
    });
    const view = renderApp(deepLinkPath(SIGNED), client);
    await waitFor(() => expect(releases).toHaveLength(1));
    act(() => view.state.setMask(true));
    await waitFor(() => expect(releases).toHaveLength(2));
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => releases[0]?.());
    expect(view.state.investigation.getState().id).toBeNull();
    expect(view.router.state.location.pathname).not.toBe(`/explore/${INVESTIGATION_A}`);
  });
});

describe('pasted text that cannot be written into an address', () => {
  it.each(['/source-a/entity/kind\ud800/A-1', '/source-a/entity/kind-a/A-1?caseRef=\udc00', '/source-a/entity/kind-a/A-1?expires=1&signature=a\ud800'])('is not a link: %j', (text) => {
    expect(readDeepLink(text, ORIGIN)).toEqual({ ok: false, reason: 'malformed' });
  });

  it('keeps a whole surrogate pair', () => {
    expect(readDeepLink('/source-a/entity/kind-a/A-1?caseRef=\ud83d\ude00', ORIGIN)).toMatchObject({ ok: true });
  });
});

describe('a refused link', () => {
  const refused = () => screen.findByRole('heading', { name: LINK_REFUSED['not-valid'].title, level: 1 });
  const DAMAGED = '/source-a/entity/kind-a/A-1?expires=1&expires=2';

  it.each(['expired', 'not-valid'] as const)('is a card over the whole window with the copy of its %s frame and nothing of the link', async (outcome) => {
    const { client } = signedIn(async () => answered(outcome));
    const view = renderApp(deepLinkPath(SIGNED), client);
    await screen.findByRole('heading', { name: LINK_REFUSED[outcome].title, level: 1 });
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(document.querySelector('.auth-plain-card')?.textContent).toBe(`${LINK_REFUSED[outcome].title}${LINK_REFUSED[outcome].text}${LINK_GO_HOME}`);
    await userEvent.click(screen.getByRole('button', { name: LINK_GO_HOME }));
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/'));
  });

  it('is what a damaged referral shows where people sign in, with no check and no open', async () => {
    for (const path of [DAMAGED, '/source-a/entity/kind-a/A-1?x=1', '/source-a/entity/kind-a/~', `/source-a/entity/kind-a/A-1?caseRef=${'a'.repeat(MAX_LINK_ADDRESS_LENGTH)}`]) {
      const { client, checks, opens } = signedIn(async () => answered('accepted'));
      const view = renderApp(path, client);
      await refused();
      expect([checks, opens], path.slice(0, 60)).toEqual([[], []]);
      view.unmount();
    }
  });

  it('is what a signed link shows where nobody signs in, damaged or not, and any other damaged one shows today\'s page', async () => {
    let asked = 0;
    const open = () => knowing([A], { openInvestigation: async () => ((asked += 1), { ok: true, value: openedOf(A.investigation, A.node, true) }) }).client;
    for (const path of [deepLinkPath(SIGNED), deepLinkPath({ ...unsigned, expires: '1' }), DAMAGED, '/source-a/entity/kind-a/~?signature=a']) {
      const view = renderApp(path, open());
      await refused();
      view.unmount();
    }
    // over the bound of a link it still says that it is signed
    const oversized = renderApp(`/source-a/entity/kind-a/A-1?signature=${'a'.repeat(MAX_LINK_ADDRESS_LENGTH)}`, open());
    await refused();
    oversized.unmount();
    renderApp('/source-a/entity/kind-a/A-1?x=1', open());
    await screen.findByRole('heading', { name: LINK_MALFORMED_TITLE, level: 1 });
    expect(screen.getByRole('navigation')).toBeTruthy();
    expect(asked).toBe(0);
  });

  it('gives a person who holds no grant for the source the page an unknown entity gets', async () => {
    const { client } = knowing([A], { getMe: async () => ({ ok: true, value: me({ identityMode: 'sso' }) }), verifyLink: async () => answered('accepted'), openInvestigation: async () => failure('NOT_FOUND') });
    renderApp(deepLinkPath(SIGNED), client);
    expect(await screen.findByRole('heading', { name: LINK_NOT_FOUND_TITLE, level: 1 })).toBeTruthy();
  });

  it('gives a Viewer who follows an accepted link the entity unsaved: no investigation is asked for', async () => {
    let opened = 0;
    const { client } = knowing([A], {
      getMe: async () => ({ ok: true, value: me({ identityMode: 'sso', capabilities: ['explore'], principal: { id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'A viewer', role: 'viewer' } }) }),
      verifyLink: async () => answered('accepted'),
      lookupEntity: async () => ({ ok: true, value: A.node }),
      openInvestigation: async () => ((opened += 1), failure('ACCESS_DENIED')),
    });
    const view = renderApp(deepLinkPath(SIGNED), client);
    await waitFor(() => expect(view.router.state.location.pathname).toBe('/explore'));
    expect(opened).toBe(0);
  });

  it('is never reached by a person with no granted source: the no-source page is the same for every address, and nothing is asked', async () => {
    const shown: string[] = [];
    let asked = 0;
    for (const path of [deepLinkPath(SIGNED), deepLinkPath({ ...SIGNED, sourceId: 'nowhere' }), deepLinkPath({ ...unsigned, sourceId: 'source-b' }), DAMAGED]) {
      const { client } = knowing([A], {
        getMe: async () => ({ ok: true, value: me({ identityMode: 'sso', sources: [] }) }),
        verifyLink: async () => ((asked += 1), answered('accepted')),
        openInvestigation: async () => ((asked += 1), failure('NOT_FOUND')),
      });
      const view = renderApp(path, client);
      await screen.findByRole('button', { name: 'Sign out' });
      shown.push(document.body.textContent ?? '');
      view.unmount();
    }
    expect(new Set(shown).size).toBe(1);
    expect(asked).toBe(0);
  });
});
