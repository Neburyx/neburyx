import { useId } from 'react';
import { MASK_BUTTON, maskHint, MASK_LOCKED_BY_POLICY, MASK_LOCKED_BY_SWITCH, MASK_OFF_STATE, maskOnState, maskPolicyState, PACK_MASK_OFF_STATE, packMaskHint } from './copy.js';

export type MaskLock = 'switch' | 'policy';

interface MaskButtonProps {
  readonly on: boolean;
  readonly lock: MaskLock | undefined;
  readonly fields: number | undefined;
  readonly names: readonly string[] | undefined;
  readonly disabled: boolean;
  readonly forPack?: boolean;
  /** Whether the person is showing the values of this source that a policy masks. */
  readonly revealed: boolean;
  readonly onToggle: () => void;
}

export function MaskButton({ on, lock, fields, names, disabled, forPack = false, revealed, onToggle }: MaskButtonProps) {
  const stateId = useId();
  const hintId = useId();
  const reasonId = useId();
  const byPolicy = lock === 'policy';
  const reason = lock === 'switch' ? MASK_LOCKED_BY_SWITCH : undefined;
  return (
    <div className="export-mask" data-policy={byPolicy ? 'true' : undefined}>
      <div className="export-mask-row">
      <button type="button" className="export-mask-toggle" data-policy={byPolicy ? 'true' : undefined} aria-pressed={on} disabled={disabled || lock !== undefined} aria-describedby={`${stateId} ${hintId}${reason === undefined ? '' : ` ${reasonId}`}`} onClick={onToggle}>
        {byPolicy ? <span className="icon icon-lock" aria-hidden="true" /> : on ? <span aria-hidden="true">✓ </span> : null}
        {MASK_BUTTON}
      </button>
      <p id={stateId} className="export-mask-state">
        {byPolicy ? maskPolicyState(fields) : on ? maskOnState(fields) : forPack ? PACK_MASK_OFF_STATE : MASK_OFF_STATE}
      </p>
      </div>
      <p id={hintId} className="export-mask-hint">
        {byPolicy ? MASK_LOCKED_BY_POLICY : forPack ? packMaskHint(revealed) : maskHint(names, revealed)}
      </p>
      {reason === undefined ? null : (
        <p id={reasonId} className="export-mask-hint">
          {reason}
        </p>
      )}
    </div>
  );
}
