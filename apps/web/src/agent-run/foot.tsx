import type { ReactNode } from 'react';
import { AGENT_COPY } from './copy.js';

/** The foot of the panel, pinned below the part that scrolls: an action where the view has one, and the note that nothing is added to the canvas, or the note of the tab shown where it has its own. */
export function AgentFoot({ children, note }: { readonly children?: ReactNode; readonly note?: ReactNode }) {
  return (
    <div className="agent-foot">
      {children}
      {note ?? <p className="agent-note">{AGENT_COPY.nothingAdded}</p>}
    </div>
  );
}
