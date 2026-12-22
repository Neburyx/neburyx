import { useEffect, useRef } from 'react';
import { useApiClient } from '../api/client-context.js';
import type { GraphNode } from '@neburyx/contracts';
import { FailureNotice } from '../failure-notice.js';
import { TRY_AGAIN } from '../investigations/messages.js';
import { maskSwitchOf } from '../mask/mask-switch.js';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { applyMaskFloor } from '../mask/mask-floor.js';
import { isLockedByPolicy, sensitiveFieldCount } from '../mask/mask-view.js';
import { ROLE_NAMES } from '../shell/person.js';
import { answeredData, useShellDataWhenProvided } from '../shell/shell-data.js';
import { useClientState, useLoadedGraph, useSessionMask } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { fieldsMasked, fieldsShown, LOCKED_BY_POLICY, lockedForRole, MASK_NOTE, MASK_SWITCH_LABEL, POLICY_NOTE, REREADING_VIEW, REREAD_FAILED } from './copy.js';

let keepFocus = false;

/** Whether a policy locks the switch: the policy holds masking on, or a property in the loaded graph or in the entity shown says it masked it. */
function useLockedByPolicy(node?: GraphNode): boolean {
  const graph = useLoadedGraph();
  const held = useStoreSelector(useClientState().maskLocked, (current) => current);
  return held || isLockedByPolicy(graph) || (node?.properties.some((property) => property.maskedBy === 'policy') ?? false);
}

/** What the person's record says of them: nothing while it has not answered, and `drawn` is false in a part of the app drawn without it. */
function useRecord(): { readonly drawn: boolean; readonly role: string | undefined; readonly seesSensitive: boolean; readonly answered: boolean } {
  const shell = useShellDataWhenProvided();
  const me = shell === undefined ? undefined : answeredData(shell.me);
  const role = me?.principal.role;
  return { drawn: shell !== undefined, answered: me !== undefined, role: role === null || role === undefined ? undefined : ROLE_NAMES[role], seesSensitive: me?.capabilities.includes('viewSensitive') ?? false };
}

/** The note under the property list: the pii rule, or why the switch is locked. */
export function MaskNote({ node }: { readonly node?: GraphNode | undefined }) {
  const locked = useLockedByPolicy(node);
  const { seesSensitive } = useRecord();
  return <p id="inspector-mask-note" className="inspector-mask-note">{locked && !seesSensitive ? POLICY_NOTE : MASK_NOTE}</p>;
}

/** The masking switch of the Properties tab. The tab is drawn again when the view is read again, so a toggle by the person leaves a mark that the next switch drawn takes the focus. */
export function MaskControl({ node }: { readonly node?: GraphNode | undefined }) {
  const state = useClientState();
  const client = useApiClient();
  const maskSwitch = maskSwitchOf(state, client);
  const mask = useSessionMask();
  const graph = useLoadedGraph();
  const profile = useProfileWhenProvided();
  const locked = useLockedByPolicy(node);
  const record = useRecord();
  const shown = mask || locked;
  // until the record has answered, nothing is offered that would unmask
  const held = locked || (shown && record.drawn && !record.answered);
  const marked = node?.properties.some((property) => property.maskedBy === 'policy') ?? false;
  const read = useStoreSelector(maskSwitch.status, (current) => current);
  const input = useRef<HTMLInputElement>(null);
  const reading = read.kind === 'reading';
  const settled = read.kind === 'idle';
  const count = sensitiveFieldCount(profile, graph);
  const hasCaption = locked || (settled && count !== undefined);
  useEffect(() => {
    if (marked) applyMaskFloor(state, client);
  }, [marked, state, client]);
  useEffect(() => {
    if (!keepFocus || reading) return;
    keepFocus = false;
    input.current?.focus();
  }, [reading]);
  return (
    <div className="inspector-mask">
      <label className="inspector-mask-card" data-locked={locked ? 'true' : undefined}>
        <span className="inspector-mask-text">
          <span id="inspector-mask-label" className="inspector-mask-label">{MASK_SWITCH_LABEL}</span>
          {locked ? (
            <span id="inspector-mask-caption" className="inspector-mask-caption">{record.answered && !record.seesSensitive && record.role !== undefined ? lockedForRole(record.role) : LOCKED_BY_POLICY}</span>
          ) : settled && count !== undefined ? (
            <span id="inspector-mask-caption" className="inspector-mask-caption">{shown ? fieldsMasked(count) : fieldsShown(count)}</span>
          ) : null}
        </span>
        <input
          ref={input}
          className="inspector-mask-toggle"
          type="checkbox"
          role="switch"
          checked={shown}
          disabled={reading}
          aria-disabled={held ? true : undefined}
          aria-labelledby="inspector-mask-label"
          aria-describedby={hasCaption ? 'inspector-mask-caption inspector-mask-note' : 'inspector-mask-note'}
          onChange={(event) => {
            if (held) return;
            keepFocus = true;
            maskSwitch.turn(event.target.checked);
          }}
        />
      </label>
      {reading ? <p role="status">{REREADING_VIEW}</p> : null}
      {read.kind === 'failed' ? (
        <div role="group" aria-label={REREAD_FAILED}>
          <FailureNotice failure={read.failure} />
          <button type="button" className="secondary" onClick={maskSwitch.retry}>
            {TRY_AGAIN}
          </button>
        </div>
      ) : null}
    </div>
  );
}
