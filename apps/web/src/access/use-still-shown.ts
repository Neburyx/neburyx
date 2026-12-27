import { useCallback, useEffect, useRef } from 'react';

/** Says whether what was pressed is still drawn: a press judged a moment later does nothing once that was taken down. */
export function useStillShown(): () => boolean {
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return useCallback(() => shown.current, []);
}
