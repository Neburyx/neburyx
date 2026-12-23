import { errorBodySchema } from '@neburyx/contracts';
import type { Fetcher } from './client.js';

/**
 * `ended`: the browser has no session any more. `replaced`: its session is another person's by now. `abandoned`: the server refused every proof the browser
 * could read, so the session was signed out, and the page stays signed out whatever that sign-out answered.
 */
export type SessionLoss = 'ended' | 'replaced' | 'abandoned';

/** The person and the proof the latest answer of `/v1/me` gave; `person` is set only where people sign in. */
export interface Holder {
  readonly person: string | undefined;
  readonly proof: string | undefined;
}

export interface SessionGuardDeps {
  /** Sends one request with the proof that is kept now. */
  readonly send: Fetcher;
  readonly holder: () => Holder;
  /** Asks `/v1/me` again and keeps what it gives. */
  readonly readMe: () => Promise<'ok' | 'none' | 'unknown'>;
  /** Signs the session out; the request has to outlive the page, which is being left. */
  readonly signOut: () => Promise<unknown>;
}

export interface SessionGuard {
  readonly fetcher: Fetcher;
  /** Hears, once, that the person's session is lost; a listener added afterwards hears it too. */
  lost(listener: (loss: SessionLoss) => void): () => void;
  /** Runs a sign-out the person asked for. No loss is reported while it is on its way, nor after it has ended the session: that is no surprise to them. */
  signingOut<T>(signOut: () => Promise<T>, ended: (answer: T) => boolean): Promise<T>;
  /** Runs a change that replaces the session. A request turned away while it is under way is judged once it is over, with the session it left. */
  replacing<T>(change: () => Promise<T>): Promise<T>;
}

/** The routes that say for themselves who the person is. The check of a deep link is asked with the session, like any read. */
const OWN_ANSWERS = /^\/v1\/(me$|auth\/(?!links\/verify$))/;

/** Where the person's password is changed, which replaces the session every other request is made with. */
export const PASSWORD_PATH = '/v1/me/password';

/** A `401`, or the `403` with no reason that a refused proof and a missing role share. */
async function troubleOf(response: Response, proof: string | undefined): Promise<'unauthenticated' | 'refused' | undefined> {
  if (response.status === 401) return 'unauthenticated';
  if (response.status !== 403 || proof === undefined) return undefined;
  try {
    const body = errorBodySchema.safeParse(await response.clone().json());
    return body.success && body.data.error.code === 'ACCESS_DENIED' && body.data.error.details?.reason === undefined ? 'refused' : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Where people sign in, asks `/v1/me` before an answer that may mean the session is gone is acted on. The same person, whose token was replaced, has the
 * request sent once more; anybody else, or nobody, is reported as the loss of the session.
 */
export function sessionGuard({ send, holder, readMe, signOut }: SessionGuardDeps): SessionGuard {
  const listeners = new Set<(loss: SessionLoss) => void>();
  let loss: SessionLoss | undefined;
  let reading: ReturnType<SessionGuardDeps['readMe']> | undefined;
  let leaving = 0;
  let replacement: Promise<void> | undefined;

  const report = (given: SessionLoss): void => {
    if (loss !== undefined || leaving > 0) return;
    loss = given;
    for (const listener of listeners) listener(given);
  };

  // the loss is reported first, so the work is dropped whether or not the sign-out is ever answered; requests turned away together sign out once
  const abandon = (): void => {
    if (loss !== undefined || leaving > 0) return;
    report('abandoned');
    void signOut();
  };

  const read = (): ReturnType<SessionGuardDeps['readMe']> =>
    (reading ??= readMe().finally(() => {
      reading = undefined;
    }));

  /** Who `/v1/me` finds now, against the person the request was sent for; `unknown` is a read that failed and says nothing. */
  async function still(person: string): Promise<'same' | 'unknown' | SessionLoss> {
    const answer = await read();
    if (answer === 'unknown') return 'unknown';
    if (answer === 'none') return 'ended';
    return holder().person === person ? 'same' : 'replaced';
  }

  const fetcher: Fetcher = async (path, init) => {
    const { person, proof } = holder();
    const first = await send(path, init);
    if (person === undefined || loss !== undefined || OWN_ANSWERS.test(path)) return first;
    const trouble = await troubleOf(first, proof);
    if (trouble === undefined) return first;
    // the change itself is judged at once: it cannot wait for itself
    if (path !== PASSWORD_PATH) await replacement;
    const found = await still(person);
    if (found === 'unknown') return first;
    if (found !== 'same') {
      report(found);
      return first;
    }
    const newer = holder().proof;
    if (trouble === 'refused' && newer === proof) return first;
    const second = await send(path, init);
    const again = await troubleOf(second, newer);
    if (again === 'unauthenticated') report('ended');
    if (again !== 'refused') return second;
    const after = await still(person);
    if (after === 'unknown') return second;
    if (after !== 'same') {
      report(after);
    } else if (holder().proof !== newer) {
      abandon();
    }
    return second;
  };

  return {
    fetcher,
    lost(listener) {
      listeners.add(listener);
      if (loss !== undefined) listener(loss);
      return () => void listeners.delete(listener);
    },
    async signingOut(work, ended) {
      leaving++;
      const answer = await work();
      if (!ended(answer)) leaving--;
      return answer;
    },
    replacing(change) {
      const answer = change();
      const over = answer.then(
        () => undefined,
        () => undefined,
      );
      replacement = over;
      void over.then(() => {
        // a read sent before the session was replaced may answer for the one that is gone
        reading = undefined;
        if (replacement === over) replacement = undefined;
      });
      return answer;
    },
  };
}
