import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from 'react';
import { useClientState } from '../state/context.js';
import { selectionChange } from './copy.js';
import { sameMembers } from './selected-rows.js';

/** One step of the table that says its own sentence: what `change` does to the selection is not said as well. */
export interface Announcer {
  step(sentence: string, change?: () => void): void;
}

interface Props {
  readonly ref?: Ref<Announcer>;
  /** A change made while the focus is in here is the table's, and is the only kind it says. */
  readonly within: RefObject<HTMLElement | null>;
  readonly nameOf: (key: string) => string | undefined;
}

export function SelectionAnnouncer({ ref, within, nameOf }: Props) {
  const { presentation, rereading } = useClientState();
  const view = presentation.view;
  const [said, setSaid] = useState('');
  const names = useRef(nameOf);
  const stepping = useRef(false);
  useImperativeHandle(ref, () => ({
    step(sentence, change) {
      stepping.current = true;
      try {
        change?.();
      } finally {
        stepping.current = false;
      }
      // the same sentence twice is the same text, which is not read again; a space that does not show makes it new
      setSaid((before) => (before === sentence ? `${sentence}\u00a0` : sentence));
    },
  }), []);
  useLayoutEffect(() => {
    names.current = nameOf;
  });
  useEffect(() => {
    let before = view.getState().selection;
    return view.subscribe(() => {
      const after = view.getState().selection;
      // most changes of the view leave the selection's own set, which spares comparing thousands of members
      if (after === before || sameMembers(after, before)) return;
      const mine = within.current?.contains(document.activeElement) === true;
      if (!stepping.current) setSaid(mine ? selectionChange(before, after, names.current) : '');
      before = after;
    });
  }, [view, within]);
  // a sentence said before a re-read can hold a name that the masking now asked for must not leave on the page
  useEffect(() => rereading.subscribe(() => setSaid('')), [rereading]);
  return (
    <p className="visually-hidden" role="status">
      {said}
    </p>
  );
}
