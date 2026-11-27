import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useClientState } from '../state/context.js';
import { selectionChange } from './copy.js';
import { sameMembers } from './selected-rows.js';

interface Props {
  /** A change made while the focus is in here is the table's, and is the only kind it says. */
  readonly within: RefObject<HTMLElement | null>;
  readonly nameOf: (key: string) => string | undefined;
}

export function SelectionAnnouncer({ within, nameOf }: Props) {
  const { presentation, rereading } = useClientState();
  const view = presentation.view;
  const [said, setSaid] = useState('');
  const names = useRef(nameOf);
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
      setSaid(mine ? selectionChange(before, after, names.current) : '');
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
