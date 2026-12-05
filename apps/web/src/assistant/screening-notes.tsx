import type { ScreeningNote } from "@neburyx/contracts";
import { createContext, useContext } from "react";
import { useClientState } from "../state/context.js";
import { ASSISTANT_COPY } from "./copy.js";

/** Whether the surface the notes are drawn on has a panel host to open the screening in; the full-page Assistant has none, so it draws no control that does nothing. */
export const ScreeningHostContext = createContext(true);

/** The server-authored message of a turn in which screening ran: the server's fixed line, never a model's, and the action that opens the results by their opaque ID. It holds nothing of what the screening found. */
export function ScreeningNotes({
  notes,
}: {
  readonly notes: readonly ScreeningNote[] | undefined;
}) {
  const state = useClientState();
  const hosted = useContext(ScreeningHostContext);
  if (notes === undefined || notes.length === 0) return null;
  return (
    <>
      {notes.map((note) => (
        <div
          key={note.screeningId}
          className="assistant-server-note"
          data-screening-id={note.screeningId}
        >
          <p className="assistant-tag">{ASSISTANT_COPY.serverAuthored}</p>
          <p className="assistant-server-line">{note.variant === 'nothing-compared' ? ASSISTANT_COPY.screeningNothingCompared : note.line}</p>
          {hosted ? (
            <button
              type="button"
              className="assistant-open-screening"
              onClick={() => state.presentation.openScreening(note.screeningId)}
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                className="assistant-open-screening-mark"
              >
                <circle cx="5" cy="5" r="3.2" />
                <path d="M7.5 7.5L10.5 10.5" />
              </svg>
              {ASSISTANT_COPY.openScreening}
            </button>
          ) : null}
        </div>
      ))}
    </>
  );
}
