import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useLocation, useNavigate } from 'react-router';
import type { OpenedLink, RedeemLinkRequest, SignInFacts } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { readLinkFragment, type LinkFragment } from './link-token.js';

export type AccountLinkView<F> =
  | { readonly kind: 'opening' | 'reopen' | 'dead' | 'failed' }
  | { readonly kind: 'ready'; readonly purpose: OpenedLink['purpose'] }
  /** `stale`: the setup timed out and no new one could be read yet, so the form cannot be finished. */
  | { readonly kind: 'form'; readonly form: F; readonly timedOut: boolean; readonly stale: boolean };

type Fields<T> = T extends { readonly token: string } ? Omit<T, 'token'> : never;
/** What finishes a link, besides its token. */
export type LinkFields = Fields<Exclude<RedeemLinkRequest, { readonly password?: never; readonly currentPassword?: never }>>;

export interface AccountLinkOptions<F extends OpenedLink> {
  /** The opened link as this page can use it; undefined for another page's kind, which is shown as a dead link. Stable between renders. */
  readonly accept: (opened: OpenedLink) => F | undefined;
  /** Drops what was typed. Stable between renders. */
  readonly forget: () => void;
  /** Drops the code alone, before a new setup is read. */
  readonly clearCode: () => void;
  /** Where the proof of the browser is refused, read it again and send once more, rather than start the setup again. */
  readonly resendAfterRefusedProof?: boolean;
}

const reasonOf = (failure: ApiFailure): string | undefined => (failure.code === 'INVALID_REQUEST' && 'details' in failure ? failure.details?.reason : undefined);

/**
 * One link of an account, from its address to its end. The token, what opening it gave and the request under way are held only here and in the page,
 * and dropped when the link is finished or dead, or the page is left.
 */
export function useAccountLink<F extends OpenedLink>({ accept, forget, clearCode, resendAfterRefusedProof = false }: AccountLinkOptions<F>) {
  const client = useApiClient();
  const navigate = useNavigate();
  const { hash, pathname, search } = useLocation();
  const [link, setLink] = useState<LinkFragment>(() => readLinkFragment(hash));
  const [view, setView] = useState<AccountLinkView<F>>({ kind: 'opening' });
  /** What the deployment says of itself to someone with no session. */
  const [facts, setFacts] = useState<SignInFacts>();
  /** `send`: the finishing call was not answered. `proof`: it could not be sent again with a new proof. */
  const [failure, setFailure] = useState<'send' | 'proof'>();
  const [busy, setBusy] = useState(false);
  /** The request under way; only its own answers are applied, and there is one at a time. */
  const attempt = useRef<AbortController | undefined>(undefined);

  // the token leaves the address, and the history entry, as soon as it is read; the same link opened again in this tab arrives here too
  useLayoutEffect(() => {
    const found = readLinkFragment(hash);
    if (found.kind === 'none') return;
    setLink((held) => (held.kind === 'token' && found.kind === 'token' && held.token === found.token ? held : found));
    void navigate({ pathname, search }, { replace: true });
  }, [hash, pathname, search, navigate]);

  const dead = useCallback((): void => {
    forget();
    setLink({ kind: 'none' });
    setView({ kind: 'dead' });
  }, [forget]);

  /**
   * Reads the sign-in facts, which give the current proof of the browser's cookie, and opens the link: a new key each time, where it has one. A refused
   * proof is read again, once. After a setup that timed out, what was typed stays.
   */
  const open = useCallback(
    async (token: string, signal: AbortSignal, timedOut: boolean): Promise<void> => {
      // after a timed-out setup the form stays, so that what was typed is not lost
      const failed = (): void => setView((shown) => (timedOut && shown.kind === 'form' ? { ...shown, stale: true } : { kind: 'failed' }));
      for (let tries = 1; ; tries += 1) {
        const read = await client.openSignIn(signal);
        if (signal.aborted) return;
        if (!read.ok) return failed();
        setFacts(read.value);
        const opened = await client.openLink({ token }, signal);
        if (signal.aborted) return;
        if (opened.ok) {
          const form = accept(opened.value);
          return form === undefined ? dead() : setView({ kind: 'form', form, timedOut, stale: false });
        }
        if (opened.failure.code === 'NOT_FOUND') return dead();
        if (opened.failure.code !== 'ACCESS_DENIED' || tries > 1) return failed();
      }
    },
    [client, accept, dead],
  );

  /** One request at a time: a second press while one is under way sends nothing. */
  const run = useCallback((task: (signal: AbortSignal) => Promise<void>): void => {
    if (attempt.current !== undefined) return;
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    void task(controller.signal).finally(() => {
      if (attempt.current !== controller) return;
      attempt.current = undefined;
      setBusy(false);
    });
  }, []);

  /** Whether the page has acted on a link: once one is used up or dead, holding none says nothing new. Not the link, which would keep its token. */
  const started = useRef(false);
  useEffect(() => {
    if (link.kind === 'none' && started.current) return;
    started.current = true;
    attempt.current?.abort();
    attempt.current = undefined;
    forget();
    setFailure(undefined);
    if (link.kind === 'malformed') {
      setView({ kind: 'dead' });
      return;
    }
    const controller = new AbortController();
    if (link.kind === 'none') {
      setView({ kind: 'reopen' });
      void client.openSignIn(controller.signal).then((read) => {
        if (read.ok && !controller.signal.aborted) setFacts(read.value);
      });
    } else {
      setView({ kind: 'opening' });
      run((signal) => open(link.token, signal, false));
    }
    return () => controller.abort();
  }, [link, client, forget, open, run]);

  useEffect(() => {
    // nothing typed or read stays in a page the browser keeps as it was left, and such a page is loaded again rather than shown
    const leave = (): void => {
      attempt.current?.abort();
      attempt.current = undefined;
      flushSync(() => {
        forget();
        setLink({ kind: 'none' });
        setView({ kind: 'reopen' });
        setBusy(false);
      });
    };
    const restored = (event: PageTransitionEvent): void => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pagehide', leave);
    window.addEventListener('pageshow', restored);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('pageshow', restored);
      attempt.current?.abort();
      attempt.current = undefined;
      started.current = false;
    };
  }, [forget]);

  /** Sends what finishes the link. `refused` takes a reason that is about what was typed, and says whether it did. */
  const finish = (fields: LinkFields, refused: (reason: string) => boolean): void => {
    if (view.kind !== 'form' || view.stale || link.kind !== 'token') return;
    const { token } = link;
    const hasSetup = 'ticket' in view.form;
    setFailure(undefined);
    run(async (signal) => {
      const send = () => client.finishLink({ token, ...fields }, signal);
      let result = await send();
      if (signal.aborted) return;
      if (!result.ok && result.failure.code === 'ACCESS_DENIED' && resendAfterRefusedProof) {
        const read = await client.openSignIn(signal);
        if (signal.aborted) return;
        if (read.ok) result = await send();
        if (signal.aborted) return;
        if (!read.ok || (!result.ok && result.failure.code === 'ACCESS_DENIED')) {
          if (!hasSetup) return setFailure('proof');
          clearCode();
          return setView((shown) => (shown.kind === 'form' ? { ...shown, stale: true } : shown));
        }
      }
      if (result.ok) {
        const { purpose } = view.form;
        forget();
        setLink({ kind: 'none' });
        return setView({ kind: 'ready', purpose });
      }
      if (result.failure.code === 'NOT_FOUND') return dead();
      const reason = reasonOf(result.failure);
      if (reason !== undefined && refused(reason)) return;
      if (reason === 'enrolment-expired' || result.failure.code === 'ACCESS_DENIED') {
        clearCode();
        return open(token, signal, true);
      }
      setFailure('send');
    });
  };

  /** After a link that could not be opened, or a new setup that could not be read. */
  const retry = (): void => {
    if (link.kind !== 'token') return;
    if (view.kind === 'failed') setView({ kind: 'opening' });
    run((signal) => open(link.token, signal, view.kind === 'form'));
  };

  const clearFailure = useCallback(() => setFailure(undefined), []);

  return { view, facts, busy, failure, finish, retry, clearFailure };
}
