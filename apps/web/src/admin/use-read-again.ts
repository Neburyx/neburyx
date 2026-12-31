import { useEffect, useRef } from 'react';

/** Reads again each time `after` changes, and not for the value it had when the reader was first drawn. */
export function useReadAgain(after: number, reload: () => void): void {
  const seen = useRef(after);
  useEffect(() => {
    if (seen.current === after) return;
    seen.current = after;
    reload();
  }, [after, reload]);
}
