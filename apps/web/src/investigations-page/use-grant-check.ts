import { useCallback, useEffect, useState } from 'react';
import type { ApiFailure } from '../api/client.js';
import { useReadMeWhenProvided, useReloadMeWhenProvided } from '../shell/shell-data.js';

export type GrantCheck =
  | { readonly status: 'not-needed' | 'reading' | 'read' }
  | { readonly status: 'failed'; readonly failure: ApiFailure; readonly retry: () => void };

/**
 * Reads the person's record again for `answer`, the number of a list answer that counted nothing of theirs: it can be so because their last grant was removed while the page was open. What the record
 * then names is read from the shell data. A record still on its way when another list is asked for, or the page is left, is asked for anew and never published.
 */
export function useGrantCheck(answer: number | undefined, listing: boolean): GrantCheck {
  const readMe = useReadMeWhenProvided();
  const reloadMe = useReloadMeWhenProvided();
  const [done, setDone] = useState<{ readonly answer: number; readonly failure?: ApiFailure } | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (answer === undefined || listing || readMe === undefined) return undefined;
    let superseded = false;
    let reading = true;
    void readMe().then((result) => {
      reading = false;
      if (!superseded) setDone(result.ok ? { answer } : { answer, failure: result.failure });
    });
    return () => {
      superseded = true;
      // a record still on its way was asked for before what came since, and may name a grant lost meanwhile: asking anew drops it, so it is told to no one
      if (reading) reloadMe();
    };
  }, [answer, listing, attempt, readMe, reloadMe]);
  const retry = useCallback(() => {
    setDone(undefined);
    setAttempt((held) => held + 1);
  }, []);
  if (answer === undefined) return { status: 'not-needed' };
  if (done?.answer !== answer) return { status: 'reading' };
  return done.failure === undefined ? { status: 'read' } : { status: 'failed', failure: done.failure, retry };
}
