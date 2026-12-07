import type { ReactNode } from 'react';
import { AGENT_COPY } from './copy.js';

/** The foot of the panel, pinned below the part that scrolls: an action where the view has one, and the note that nothing is added to the canvas. */
export function AgentFoot({ children }: { readonly children?: ReactNode }) {
  return (
    <div className="agent-foot">
      {children}
      <p className="agent-note">{AGENT_COPY.nothingAdded}</p>
    </div>
  );
}
