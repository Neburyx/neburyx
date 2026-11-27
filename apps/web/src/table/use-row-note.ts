import { useCallback, useEffect, useRef, useState } from 'react';

/** A note about one row: said once for each time it is asked, and gone when it is dismissed or the selection moves on. */
export function useRowNote(selection: ReadonlySet<string>): { readonly said: string; readonly say: (note: string) => void; readonly dismiss: () => void } {
  const [held, setHeld] = useState<{ readonly note: string; readonly selection: ReadonlySet<string> | undefined }>({ note: '', selection: undefined });
  const latest = useRef(selection);
  const waiting = useRef(0);
  useEffect(() => () => cancelAnimationFrame(waiting.current), []);
  latest.current = selection;
  const say = useCallback((note: string): void => {
    cancelAnimationFrame(waiting.current);
    // emptied first and filled a frame later, so that the same note is heard again the next time
    setHeld({ note: '', selection: undefined });
    waiting.current = requestAnimationFrame(() => setHeld({ note, selection: latest.current }));
  }, []);
  const dismiss = useCallback((): void => {
    cancelAnimationFrame(waiting.current);
    setHeld({ note: '', selection: undefined });
  }, []);
  return { said: held.selection === selection ? held.note : '', say, dismiss };
}
