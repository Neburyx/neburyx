import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DEMO_OPENING } from '../investigations/messages.js';
import { isViewOnly } from '../shell/person.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { useMaskSettings } from '../state/context.js';
import { demoCaseLabel, type DemoCaseEntry } from './demo-case.js';
import { newDemoOpen, useDemoCaseOpen } from './use-demo-case-open.js';

export function OpenDemoCase({ entry, label, offered, className, icon }: { readonly entry: DemoCaseEntry; readonly label: string; readonly offered: number; readonly className: string; readonly icon?: ReactNode }) {
  const openCase = useDemoCaseOpen();
  const settings = useMaskSettings();
  const me = answeredData(useShellData().me);
  const principalId = me?.principal.id;
  const viewOnly = isViewOnly(me);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [opening, setOpening] = useState(false);
  const attempt = useRef<AbortController | undefined>(undefined);
  // leaving the page, or a change of what the open depends on, ends this button's own open and no other
  useEffect(() => () => attempt.current?.abort(), [settings, principalId, viewOnly]);

  const open = (): void => {
    const controller = newDemoOpen();
    // a button whose open is ended says so no longer
    controller.signal.addEventListener('abort', () => setOpening(false));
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
