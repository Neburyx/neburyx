import { useEffect, useRef } from 'react';
import { useApiClient } from '../api/client-context.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { keepReturn, markSessionEnded } from '../sign-in/return-address.js';
import { useClientState } from '../state/context.js';
import { peopleSignIn } from './identity-mode.js';
import { signInPathOf } from './sign-in-path.js';
import { leavePage } from './leave-page.js';
import { sessionChannel, type SessionChannel } from './session-channel.js';

export interface SessionWatchProps {
  readonly channel?: SessionChannel;
  readonly leave?: typeof leavePage;
}

/** Where people sign in: a tab whose person signed out or changed in another tab, or under it, drops its work and loads afresh. */
export function SessionWatch({ channel = sessionChannel(), leave = leavePage }: SessionWatchProps) {
  const { me } = useShellData();
  const answered = answeredData(me);
  const principalId = answered !== undefined && peopleSignIn(answered.identityMode) ? answered.principal.id : undefined;
  const signInPath = signInPathOf(answered);
  const state = useClientState();
  const client = useApiClient();
  const shown = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (principalId === undefined) return undefined;
    const drop = (to: string): void => leave(to, draftSyncOf(state, client));
    if (shown.current !== undefined && shown.current !== principalId) {
      drop('/');
      return undefined;
    }
    shown.current = principalId;
    const stop = channel.hear((news) => {
      if (news.kind === 'signed-out') drop(signInPath);
      else if (news.principalId !== principalId) drop('/');
      // the session of this browser was replaced in another tab: the proof of the new one is read before this tab needs it
      else if (news.kind === 'renewed') void client.getMe();
    });
    const unheard = client.sessionLost((loss) => {
      if (loss === 'replaced') return drop('/');
      // the page signs the session out itself, so the other tabs are told as of any sign-out
      if (loss === 'abandoned') channel.tell({ kind: 'signed-out' });
      // the address is kept and the notice marked for the page that comes next, so both are written as this one is emptied
      const from = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      leave(signInPath, draftSyncOf(state, client), undefined, () => {
        keepReturn(from);
        markSessionEnded(loss === 'abandoned');
      });
    });
    channel.tell({ kind: 'person', principalId });
    return () => {
      stop();
      unheard();
    };
  }, [principalId, signInPath, channel, leave, state, client]);
  return null;
}
