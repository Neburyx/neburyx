import { act } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { MeResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { me } from '../test-utils.js';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import type { ClientState } from '../state/client-state.js';
import { bindHeldAccess } from './held-access.js';
import type { HeldUnder } from './held-made.js';

export const TAGS: HeldUnder = { allowance: 'a'.repeat(43), identity: 'i'.repeat(43) };
export const OTHER_ALLOWANCE: HeldUnder = { ...TAGS, allowance: 'b'.repeat(43) };
export const OTHER_IDENTITY: HeldUnder = { ...TAGS, identity: 'j'.repeat(43) };

/** An answer as the server sends it under `tags`. */
export const under = <T extends object>(answer: T, tags: HeldUnder | undefined): T => (tags === undefined ? answer : { ...answer, allowanceTag: tags.allowance, sourceTag: tags.identity });

/** The access tag the sources of a restricted person's record carry, and the reads by reference made under it. */
export const ACCESS = 'x'.repeat(43);

/** A signed-in person's record that a test changes: the tags of one source, whether it can be read, and how often it was. */
export function heldRecord(state: ClientState, { sourceId = 'a', identityMode = 'user_based' as MeResponse['identityMode'], client = {} as Partial<ApiClient>, restricted = false, accessed = false, second = undefined as string | undefined } = {}) {
  let tags: HeldUnder | undefined = TAGS;
  let secondTags: HeldUnder | undefined = TAGS;
  let readable = true;
  let listed = true;
  let access = ACCESS;
  let reads = 0;
  let waiting: Promise<void> | undefined;
  const record = (): MeResponse => ({
    ...me({ identityMode }),
    sources: !listed ? [] : [
      under({ sourceId, viewSensitive: true, maskedByPolicy: false, canReveal: true, synthetic: true, ...(restricted ? { reusable: false, access } : accessed ? { access } : {}) }, tags),
      ...(second === undefined ? [] : [under({ sourceId: second, viewSensitive: true, maskedByPolicy: false, canReveal: true, synthetic: true }, secondTags)]),
    ],
  });
  const shell = createShellData(
    fakeClient({
      getMe: async () => {
        reads += 1;
        await waiting;
        return readable ? { ok: true, value: record() } : { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };
      },
      getAiStatus: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }),
      getSources: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }),
      getSignInFacts: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }),
      ...client,
    }),
  );
  bindHeldAccess(state, shell);
  /** Reads the record again, as the application does when something says access may have changed. */
  const readAgain = async (): Promise<void> => {
    await act(async () => {
      shell.getState().reloadMe();
    });
  };
  return {
    shell,
    within: (children: ReactNode) => <ShellDataProvider store={shell}>{children}</ShellDataProvider>,
    reads: () => reads,
    /** Keeps every reading from now on from answering until what is returned is called. */
    hold(): () => void {
      let release = (): void => undefined;
      waiting = new Promise((resolve) => (release = resolve));
      return () => release();
    },
    readAgain,
    async change(next: HeldUnder | undefined): Promise<void> {
      tags = next;
      await readAgain();
    },
    /** The same for the second source alone. */
    async changeSecond(next: HeldUnder | undefined): Promise<void> {
      secondTags = next;
      await readAgain();
    },
    /** Changes what the server would answer without the page reading it. */
    changeQuietly(next: HeldUnder | undefined): void {
      tags = next;
    },
    /** The access tag the record gives from the next reading. */
    moveAccess(next: string): void {
      access = next;
    },
    /** Takes every source from the record, as a lost grant does. */
    async drop(): Promise<void> {
      listed = false;
      await readAgain();
    },
    fail(): void {
      readable = false;
    },
    restore(): void {
      readable = true;
    },
  };
}
