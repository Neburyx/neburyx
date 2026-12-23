import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DEMO_OPENING } from '../investigations/messages.js';
import { useMaskSettings } from '../state/context.js';
import { demoCaseLabel, type DemoCaseEntry } from './demo-case.js';
import { useDemoCaseOpen } from './use-demo-case-open.js';

/** The open that is waiting, shared by every demo button of the page, so the newest activation is the one that counts and an earlier answer is never applied after it. */
let pending: AbortController | undefined;

/** The button that opens a demo case. */
export function OpenDemoCase({ entry, label, offered, className, icon }: { readonly entry: DemoCaseEntry; readonly label: string; readonly offered: number; readonly className: string; readonly icon?: ReactNode }) {
  const openCase = useDemoCaseOpen();
  const settings = useMaskSettings();
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [opening, setOpening] = useState(false);
  const attempt = useRef<AbortController | undefined>(undefined);
  // leaving the page, or a change of masking, ends this button's own open and no other
  useEffect(() => () => attempt.current?.abort(), []);
  useEffect(() => {
    attempt.current?.abort();
    setOpening(false);
  }, [settings]);

  const open = (): void => {
    pending?.abort();
    const controller = new AbortController();
    // the button whose open this one ends says so no longer
    controller.signal.addEventListener('abort', () => setOpening(false));
    pending = controller;
    attempt.current = controller;
    setProblem(undefined);
    setOpening(true);
    void openCase(entry, controller.signal).then((failed) => {
      if (controller.signal.aborted) return;
      setOpening(false);
      setProblem(failed);
    });
  };

  return (
    <>
      <button type="button" className={className} onClick={open}>
        {icon}
        {demoCaseLabel(label, entry, offered)}
      </button>
      {opening ? <p role="status">{DEMO_OPENING}</p> : null}
      {problem === undefined ? null : <p role="alert">{problem}</p>}
    </>
  );
}
