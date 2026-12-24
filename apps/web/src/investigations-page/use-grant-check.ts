import { useCallback, useEffect, useState } from 'react';
import type { ApiFailure } from '../api/client.js';
import { useReadMeWhenProvided } from '../shell/shell-data.js';

export type GrantCheck =
  | { readonly status: 'not-needed' | 'reading' | 'read' }
  | { readonly status: 'failed'; readonly failure: ApiFailure; readonly retry: () => void };

/**
 * Reads the person's record again for `answer`, the number of a list answer that counted nothing of theirs: it can be so because their last grant was removed while the page was open. What the record
 * then names is read from the shell data. An answer to an earlier list, or one that arrives after the page is left, changes nothing.
 */
export function useGrantCheck(answer: number | undefined): GrantCheck {
  const readMe = useReadMeWhenProvided();
  const [done, setDone] = useState<{ readonly answer: number; readonly failure?: ApiFailure } | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (answer === undefined || readMe === undefined) return undefined;
    let superseded = false;
    void readMe().then((result) => {
      if (!superseded) setDone(result.ok ? { answer } : { answer, failure: result.failure });
    });
    return () => {
      superseded = true;
    };
  }, [answer, attempt, readMe]);
  const retry = useCallback(() => {
    setDone(undefined);
    setAttempt((held) => held + 1);
  }, []);
  if (answer === undefined) return { status: 'not-needed' };
  if (done?.answer !== answer) return { status: 'reading' };
  return done.failure === undefined ? { status: 'read' } : { status: 'failed', failure: done.failure, retry };
}
