import { useRef, useState, type RefObject } from 'react';
import { isServerFailure, type ApiFailure, type ApiResult } from '../api/client.js';
import { useShellData } from '../shell/shell-data.js';

interface Choice<V> {
  readonly value: V;
  /** The version it was chosen on: a newer one in the answer means the newest has been read. */
  readonly from: number;
  /** A save of it came second: it waits for the newest to be read. */
  readonly refused?: boolean;
}

interface Held {
  readonly origin: 'deployment' | 'console' | 'default' | null;
  readonly savedUnreadable: boolean;
  readonly version: number;
  readonly changeable: boolean;
}

interface Source<T, V> {
  readonly read: T;
  /** The value in force; `null` when it cannot be read. */
  readonly valueOf: (held: T) => V | null;
  readonly put: (body: { value: V; expectedVersion: number }) => Promise<ApiResult<T>>;
  readonly reload: () => void;
}

/** A retention chosen in a list and held until it is saved, with what a save of it came to. */
export function useRetentionChoice<T extends Held, V>({ read, valueOf, put, reload }: Source<T, V>) {
  const { refuseAdminRead } = useShellData();
  const [saved, setSaved] = useState<T>();
  const [choice, setChoice] = useState<Choice<V>>();
  const [failed, setFailed] = useState<{ readonly value: V; readonly failure: ApiFailure }>();
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  // what a save answered stands until a read of the settings holds it or something newer, or says that it no longer applies
  const retention = saved !== undefined && saved.version > read.version && !read.savedUnreadable && read.origin !== 'deployment' ? saved : read;
  const { version, changeable } = retention;
  const current = valueOf(retention);
  // a choice that the newest version already holds, or that can no longer be saved, is gone
  const unsaved = choice !== undefined && changeable && !(version > choice.from && current === choice.value) ? choice : undefined;
  if (choice !== undefined && unsaved === undefined) setChoice(undefined);
  const stale = unsaved?.refused === true && version <= unsaved.from;

  async function save({ value, from }: Choice<V>) {
    // one save at a time: a second one while it runs sends nothing
    if (busy.current) return;
    busy.current = true;
    setSaving(true);
    setFailed(undefined);
    const result = await put({ value, expectedVersion: from });
    busy.current = false;
    setSaving(false);
    if (result.ok) {
      setSaved(result.value);
      setChoice(undefined);
      reload();
      return;
    }
    const { failure } = result;
    if (failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED') refuseAdminRead?.(failure);
    else if (isServerFailure(failure) && failure.code === 'CONFLICT' && failure.details?.reason === undefined) setChoice({ value, from, refused: true });
    else {
      setFailed({ value, failure });
      // the change may have been made or refused for something that is different now
      reload();
    }
  }

  return {
    retention,
    unsaved,
    stale,
    saving,
    failed,
    busy,
    save,
    /** A choice is held until it is saved: a list can change its value on every arrow key. */
    choose(value: V) {
      setFailed(undefined);
      setChoice(value === current ? undefined : { value, from: version });
    },
    discard: () => setChoice(undefined),
  };
}

interface UnsavedProps {
  /** What is being changed, as the sentence names it. */
  readonly what: string;
  readonly was: string;
  readonly refused: boolean;
  readonly blocked: boolean;
  readonly list: RefObject<HTMLSelectElement | null>;
  readonly save: () => void;
  readonly discard: () => void;
}

export function UnsavedRetention({ what, was, refused, blocked, list, save, discard }: UnsavedProps) {
  // the control pressed leaves the page, so the focus goes to the list
  const focusList = () => list.current?.focus();
  return (
    <>
      {refused ? <p role="status" className="ai-privacy-reason">Not saved: someone else changed the {what}.</p> : null}
      <p className="ai-privacy-reason ai-privacy-unsaved">Your unsaved value · was {was}</p>
      <div className="ai-privacy-actions">
        <button type="button" className="primary" aria-disabled={blocked} onClick={() => (blocked ? undefined : (focusList(), save()))}>
          Save changes
        </button>
        <button type="button" className="secondary" onClick={() => (focusList(), discard())}>
          Discard
        </button>
      </div>
    </>
  );
}
