import { useCallback } from 'react';
import { useNavigate } from 'react-router';
import { useApiClient } from '../api/client-context.js';
import { failureText } from '../failure-notice.js';
import { DEMO_OPEN_FAILED, PROMPT_NOT_FOUND } from '../investigations/messages.js';
import { openEntity } from '../investigations/open-flow.js';
import { EXPLORE_PATH, exploreAddressOf } from '../shell/navigation.js';
import { isViewOnly } from '../shell/person.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { useClientState } from '../state/context.js';
import type { DemoCaseEntry } from './demo-case.js';

/** The demo open that is waiting, shared by every way of asking for one, so the newest is the one that counts and an earlier answer is never applied after it. */
let pending: AbortController | undefined;

/** Ends the demo open that is waiting and gives the controller of a new one. */
export function newDemoOpen(): AbortController {
  pending?.abort();
  pending = new AbortController();
  return pending;
}

/**
 * Opens a demo case as any entity is opened, with no deep link: the product names it itself, so there is no link to check. Goes to the investigation that is
 * shown, and gives the sentence that says why when nothing could be opened.
 */
export function useDemoCaseOpen(): (entry: DemoCaseEntry, signal: AbortSignal, mark?: string) => Promise<string | undefined> {
  const navigate = useNavigate();
  const client = useApiClient();
  const state = useClientState();
  const me = answeredData(useShellData().me);
  const principalId = me?.principal.id;
  const viewOnly = isViewOnly(me);
  return useCallback(
    async ({ sourceId, entityType, stableId, caseRef }, signal, mark) => {
      // the page that offers a demo case is shown once the person is known
      if (principalId === undefined) return DEMO_OPEN_FAILED;
      const answer = await openEntity(client, state, { sourceId, entity: { sourceId, entityType, stableId }, caseRef }, { principalId, viewOnly }, signal);
      if (signal.aborted) return undefined;
      if (answer.kind === 'held') {
        const held = state.investigation.getState().id;
        void navigate(held === null ? '/' : `${EXPLORE_PATH}/${held}`);
      } else if (answer.kind === 'shown') {
        // a caller that must tell this open's arrival from any other navigation gives it a mark
        void navigate(exploreAddressOf(answer.id), { state: { resumed: answer.created === false, ...(mark === undefined ? {} : { demoOpen: mark }) } });
      } else {
        return `${DEMO_OPEN_FAILED} ${answer.failure.code === 'NOT_FOUND' ? PROMPT_NOT_FOUND : failureText(answer.failure)}`;
      }
      return undefined;
    },
    [navigate, client, state, principalId, viewOnly],
  );
}
