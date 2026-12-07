import { useId } from 'react';
import { LEADS_COPY } from './copy.js';
import type { AddState } from './use-lead-add.js';

/** Why an add is off: the investigation is closed or archived, or the leads were read before its source or the masking changed. */
export type AddBlock = 'closed' | 'out-of-date';

const BLOCK_TIPS: { readonly [B in AddBlock]: string } = { closed: LEADS_COPY.closed, 'out-of-date': LEADS_COPY.outOfDate };

/** The add button: off while its add works, and off with a tip that says why where the investigation cannot take it; the tip is its accessible description too. */
export function AddButton({ label, state, block, onAdd }: { readonly label: string; readonly state: AddState | undefined; readonly block: AddBlock | undefined; readonly onAdd: () => void }) {
  const tipId = useId();
  const adding = state === 'adding';
  const off = adding || block !== undefined;
  return (
    <span className="lead-tip-host">
      <button
        type="button"
        className="lead-add"
        aria-disabled={off ? 'true' : undefined}
        aria-busy={adding ? 'true' : undefined}
        aria-describedby={block === undefined ? undefined : tipId}
        onClick={() => {
          if (!off) onAdd();
        }}
      >
        {adding ? LEADS_COPY.adding : label}
      </button>
      {block === undefined ? null : (
        <span id={tipId} role="tooltip" className="lead-tip">
          {BLOCK_TIPS[block]}
        </span>
      )}
    </span>
  );
}

/** The red line under a lead whose add did not happen: a failed read, or a change while it worked. */
export function AddLine({ state }: { readonly state: AddState | undefined }) {
  if (state !== 'failed' && state !== 'dropped') return null;
  return (
    <p className="lead-failed" role="alert">
      {state === 'failed' ? LEADS_COPY.notAdded : LEADS_COPY.dropped}
    </p>
  );
}
