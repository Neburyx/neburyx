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
import { fieldsMasked, fieldsShown, GRANT_NOTE, LOCKED_BY_POLICY, lockedForRole, MASK_NOTE, MASK_SWITCH_LABEL, NO_SOURCE_GRANT_NOTE, POLICY_FIXED_NOTE, POLICY_NOTE, REREADING_VIEW, REREAD_FAILED, SHOWN_BY_GRANT } from './copy.js';

let keepFocus = false;

/** Whether a policy locks the switch: the policy holds masking on, or a property in the loaded graph or in the entity shown says it masked it. */
function useLockedByPolicy(node?: GraphNode): boolean {
  const graph = useLoadedGraph();
  const held = useStoreSelector(useClientState().maskLocked, (current) => current);
  return held || isLockedByPolicy(graph) || (node?.properties.some((property) => property.maskedBy === 'policy') ?? false);
}

interface PersonRecord {
  readonly drawn: boolean;
  readonly role: string | undefined;
  readonly seesSensitive: boolean;
  readonly answered: boolean;
  readonly governed: boolean;
  readonly grantedHere: boolean;
  readonly revealable: boolean;
  readonly settled: boolean;
}

/** What the person's record says of them: nothing while it has not answered, and `drawn` is false in a part of the app drawn without it. `governed` says that a policy masks the source shown, `grantedHere` that the person holds its grant, `revealable` that they may turn that masking off, `settled` that the record is not being read or failed. */
function useRecord(): PersonRecord {
  const shell = useShellDataWhenProvided();
  const shownSource = useStoreSelector(useClientState().investigation, (current) => current.sourceId);
  const me = shell === undefined ? undefined : answeredData(shell.me);
  const role = me?.principal.role;
  const here = me?.sources.find((source) => source.sourceId === shownSource);
  const governed = here?.maskedByPolicy ?? false;
  const settled = shell !== undefined && shell.me.phase === 'ready' && shell.me.failure === undefined;
  return { drawn: shell !== undefined, answered: me !== undefined, governed, grantedHere: here?.viewSensitive ?? false, revealable: governed && (here?.canReveal ?? false), settled, role: role === null || role === undefined ? undefined : ROLE_NAMES[role], seesSensitive: (me?.capabilities.includes('viewSensitive') ?? false) || (me?.sources.some((source) => source.viewSensitive) ?? false) };
}

/** The note says that masking can be turned off only to a person who may, or where no policy holds it. */
function noteOf(locked: boolean, record: PersonRecord): string {
  if (!locked) return record.revealable ? GRANT_NOTE : MASK_NOTE;
  // the grant of the source first: a grant of some source says nothing of this one
  if (record.grantedHere) return POLICY_FIXED_NOTE;
  return record.seesSensitive ? NO_SOURCE_GRANT_NOTE : POLICY_NOTE;
}

/** The note under the property list: the pii rule, the grant that lets it be turned off, or why the switch is locked. */
export function MaskNote({ node }: { readonly node?: GraphNode | undefined }) {
  const locked = useLockedByPolicy(node);
  const record = useRecord();
  return <p id="inspector-mask-note" className="inspector-mask-note">{noteOf(locked, record)}</p>;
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
  // until the record has answered, and while it is read again for a source a policy masks, nothing is offered that would unmask
  const held = locked || (shown && record.drawn && (!record.answered || (record.governed && !record.settled)));
  const marked = node?.properties.some((property) => property.maskedBy === 'policy') ?? false;
  const sourceId = node?.ref.sourceId;
  const read = useStoreSelector(maskSwitch.status, (current) => current);
  const input = useRef<HTMLInputElement>(null);
  const reading = read.kind === 'reading';
  const settled = read.kind === 'idle';
  const count = sensitiveFieldCount(profile, graph);
  const lockCaption = record.answered && !record.seesSensitive && !record.grantedHere && record.role !== undefined ? lockedForRole(record.role) : LOCKED_BY_POLICY;
  const stateCaption = !settled ? undefined : !shown && record.revealable ? SHOWN_BY_GRANT : count === undefined ? undefined : shown ? fieldsMasked(count) : fieldsShown(count);
  const caption = locked ? lockCaption : stateCaption;
  const byGrant = !shown && record.revealable;
  useEffect(() => {
    if (marked && sourceId !== undefined) applyMaskFloor(state, client, sourceId);
  }, [marked, sourceId, state, client]);
  useEffect(() => {
    if (!keepFocus || reading) return;
    keepFocus = false;
    input.current?.focus();
  }, [reading]);
  return (
    <div className="inspector-mask">
      <label className="inspector-mask-card" data-locked={locked ? 'true' : undefined} data-by-grant={byGrant ? 'true' : undefined}>
        <span className="inspector-mask-text">
          <span id="inspector-mask-label" className="inspector-mask-label">{MASK_SWITCH_LABEL}</span>
          {caption === undefined ? null : <span id="inspector-mask-caption" className="inspector-mask-caption">{caption}</span>}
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
          aria-describedby={caption === undefined ? 'inspector-mask-note' : 'inspector-mask-caption inspector-mask-note'}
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
