import { useCallback, useLayoutEffect, useState } from 'react';
import type { AdminUserGrantsResponse, AdminUsersResponse, DirectoryUser, GrantChange, GrantSource } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiFailure } from '../api/client.js';
import { boundedRead } from '../api/read-wait.js';
import { UNEXPECTED, useRequest } from '../api/use-request.js';
import { FailureBox } from '../failure-box.js';
import { FailureNotice } from '../failure-notice.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { GRANTS_COPY, SAVE_REFUSALS } from './grants-copy.js';
import { SidePanel } from './side-panel.js';
import { IDENTITY_LINES, USERS_COPY, roleName } from './users-copy.js';

/** Refusals of a save that say for certain that nothing was stored, so the draft stays. */
const NOT_STORED: ReadonlySet<string> = new Set(['INVALID_REQUEST', 'NOT_FOUND', 'AUDIT_UNAVAILABLE']);

type Notice =
  | { readonly kind: OwnAccess }
  /** A refusal that needs the stored grants to be read again before anything more can be saved. */
  | { readonly kind: 'refused'; readonly text: string }
  /** Someone else saved first: what the person ticked stays until the newer grants have been read. */
  | { readonly kind: 'changed'; readonly from: AdminUserGrantsResponse };

interface Ticks {
  readonly held?: boolean;
  readonly sensitive?: boolean;
}

/** Only what the person changed, so that a newer answer shows through everywhere else. */
type Draft = Readonly<Record<string, Ticks>>;

/** A source as the panel shows it: the stored grant under the person's ticks, within what the account and role allow. */
function shownSource(source: GrantSource, ticks: Ticks | undefined, answer: AdminUserGrantsResponse) {
  const held = answer.disabled && !source.held ? false : (ticks?.held ?? source.held);
  // a sensitive grant goes with its source, and only an Investigator's can be turned on
  // nothing about a disabled person's sensitive grant can be changed, also where it was ticked before they were disabled
  const allowed = answer.disabled ? source.sensitive : answer.role === 'investigator' ? (ticks?.sensitive ?? source.sensitive) : ticks?.sensitive === false ? false : source.sensitive;
  return { held, sensitive: held && allowed };
}

/** The ticks that still differ from what is stored. */
function stillChanged(draft: Draft, answer: AdminUserGrantsResponse): Draft {
  return Object.fromEntries(answer.sources.flatMap((source) => {
    const ticks = draft[source.sourceId];
    if (ticks === undefined) return [];
    const left: Ticks = {
      ...(ticks.held !== undefined && ticks.held !== source.held ? { held: ticks.held } : {}),
      ...(ticks.sensitive !== undefined && ticks.sensitive !== source.sensitive ? { sensitive: ticks.sensitive } : {}),
    };
    return Object.keys(left).length === 0 ? [] : [[source.sourceId, left]];
  }));
}

/** Failures of a read that say nothing about who may see it. Only after one of these does an earlier answer stay on screen. */
const SAYS_NOTHING_OF_ACCESS: ReadonlySet<ApiFailure['code']> = new Set<ApiFailure['code']>(['NETWORK_UNAVAILABLE', 'UNREADABLE_RESPONSE', 'UNEXPECTED_FAILURE', 'INTERNAL_ERROR', 'AUDIT_UNAVAILABLE', 'RATE_LIMITED']);

const reasonOf = (failure: ApiFailure): string | undefined => ('details' in failure ? failure.details?.reason : undefined);

interface EditorProps {
  readonly userId: string;
  readonly onClose: () => void;
  /** The stored grants changed, or may have: the list behind the panel is out of date. */
  readonly onSaved: () => void;
  /** The caller's own access changed with this save: the shell reads it afresh, which starts the page again. */
  readonly onOwnAccess: (kind: OwnAccess) => void;
}

/** What the page says once it has started again after a save that changed the caller's own access. */
export type OwnAccess = 'saved' | 'access-changed' | 'unknown';

function SourceRow({ source, shown, answer, off, onHeld, onSensitive }: {
  readonly source: GrantSource;
  readonly shown: { readonly held: boolean; readonly sensitive: boolean };
  readonly answer: AdminUserGrantsResponse;
  readonly off: boolean;
  readonly onHeld: (held: boolean) => void;
  readonly onSensitive: (sensitive: boolean) => void;
}) {
  const investigator = answer.role === 'investigator';
  // a flag kept for a role it has no effect on may be turned off, never on
  const stored = !investigator && source.sensitive && source.held;
  return (
    <li>
      <label className="access-source">
        <input type="checkbox" checked={shown.held} disabled={off || (answer.disabled && !source.held)} onChange={(event) => onHeld(event.target.checked)} />
        {source.name}
      </label>
      {investigator || stored ? (
        <label className="access-source access-source-sensitive">
          <input
            type="checkbox"
            aria-label={`${investigator ? USERS_COPY.sensitive : GRANTS_COPY.storedSensitive}: ${source.name}`}
            checked={shown.sensitive}
            disabled={off || answer.disabled || !shown.held}
            onChange={(event) => onSensitive(event.target.checked)}
          />
          {investigator ? USERS_COPY.sensitive : GRANTS_COPY.storedSensitive}
        </label>
      ) : null}
      {answer.role === 'administrator' && shown.held ? <p className="access-source-note">{GRANTS_COPY.byRole}</p> : null}
    </li>
  );
}

/** What the role means for sensitive properties, where no grant decides it. */
function RoleLine({ answer }: { readonly answer: AdminUserGrantsResponse }) {
  const stored = answer.sources.some((source) => source.held && source.sensitive);
  if (answer.role === 'investigator') return null;
  if (answer.role === 'administrator') return stored ? <p className="access-role-line">{GRANTS_COPY.storedForAdministrator}</p> : null;
  return (
    <div className="access-role-line">
      <label className="access-source">
        <input type="checkbox" checked={false} disabled readOnly />
        {USERS_COPY.sensitive}
      </label>
      <p>{answer.role === null ? GRANTS_COPY.noRole : GRANTS_COPY.viewer}</p>
      {stored ? <p>{GRANTS_COPY.storedWithoutEffect}</p> : null}
    </div>
  );
}

function GrantEditor({ userId, onClose, onSaved, onOwnAccess }: EditorProps) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminUserGrants(userId, own), signal), [client, userId]);
  const { state, reload } = useRequest(load);
  const { me, reload: reloadShell, reloadMe, refuseAdminRead } = useShellData();
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [failed, setFailed] = useState<ApiFailure>();
  const answer = answeredData(state);
  const readFailure = retainedFailure(state);
  const refused = readFailure?.code === 'ACCESS_DENIED' || readFailure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (readFailure !== undefined && refused) refuseAdminRead?.(readFailure);
  }, [readFailure, refused, refuseAdminRead]);

  // the reload after someone else's save has answered: what now equals the stored grants is no longer a change
  useLayoutEffect(() => {
    if (notice?.kind !== 'changed' || state.phase !== 'ready' || readFailure !== undefined || answer === undefined || answer === notice.from) return;
    setDraft((before) => stillChanged(before, answer));
    setNotice(undefined);
  }, [notice, state.phase, readFailure, answer]);

  const changedElsewhere = notice?.kind === 'changed';
  // a failed reload of the newer grants keeps the ticks; a refusal keeps nothing
  const reloadFailed = changedElsewhere && readFailure !== undefined && SAYS_NOTHING_OF_ACCESS.has(readFailure.code) && answer !== undefined;
  if (readFailure !== undefined && !reloadFailed) {
    // nothing read earlier stays beside a failed read: it may no longer be so
    if (reasonOf(readFailure) === 'not-editable') return <p>{USERS_COPY.notEditable}</p>;
    return <FailureBox failure={readFailure} retry={{ name: RETRY_NAMES.grants, run: refused || reasonOf(readFailure) === 'read-access-changed' ? reloadMe : reload }} />;
  }
  if (answer === undefined) return <p role="status">{GRANTS_COPY.loading}</p>;

  const shownOf = (source: GrantSource) => shownSource(source, draft[source.sourceId], answer);
  const changes: GrantChange[] = answer.sources.flatMap((source) => {
    const shown = shownOf(source);
    return shown.held === source.held && shown.sensitive === source.sensitive ? [] : [{ sourceId: source.sourceId, held: shown.held, sensitive: shown.sensitive }];
  });
  const reading = state.phase === 'loading';
  const stale = notice?.kind === 'refused';
  const off = saving || reading;
  const set = (sourceId: string, next: (ticks: Ticks) => Ticks) => {
    // a tick taken back is no change: left in the draft, it would become one against somebody else's newer save
    setDraft((before) => stillChanged({ ...before, [sourceId]: next(before[sourceId] ?? {}) }, answer));
    setNotice((before) => (before?.kind === 'refused' || before?.kind === 'changed' ? before : undefined));
  };
  const readAgain = () => {
    setDraft({});
    setNotice(undefined);
    setFailed(undefined);
    reload();
    onSaved();
  };
  /** Shows the grants as stored now, under a line that says why the draft is gone. */
  const showStored = (next: Notice) => {
    readAgain();
    setNotice(next);
  };
  const save = async () => {
    setSaving(true);
    setNotice(undefined);
    setFailed(undefined);
    const self = answeredData(me)?.principal.id === userId;
    const result = await boundedRead((own) => client.putAdminUserGrants(userId, { expectedVersion: answer.version, changes }, own)).catch(() => UNEXPECTED);
    setSaving(false);
    if (result.ok) {
      showStored({ kind: 'saved' });
      // the person's own sources changed: the shell reads them afresh and drops what it may no longer show
      if (self) {
        onOwnAccess('saved');
        reloadShell();
      }
      return;
    }
    const { failure } = result;
    if (failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED') {
      refuseAdminRead?.(failure);
      reloadMe();
      return;
    }
    if (failure.code === 'CONFLICT') {
      const reason = reasonOf(failure);
      if (reason === 'read-access-changed') {
        showStored({ kind: 'access-changed' });
        onOwnAccess('access-changed');
        reloadMe();
        return;
      }
      setNotice(reason === 'grants-changed' ? { kind: 'changed', from: answer } : { kind: 'refused', text: SAVE_REFUSALS.get(reason ?? '') ?? GRANTS_COPY.conflict });
      return;
    }
    if (NOT_STORED.has(failure.code)) setFailed(failure);
    else {
      showStored({ kind: 'unknown' });
      // the change may be stored, so the caller's own sources are read afresh too
      if (self) {
        onOwnAccess('unknown');
        reloadShell();
      }
    }
  };

  return (
    <>
      {changedElsewhere ? (
        <div className="access-conflict" role="alert">
          <strong>{GRANTS_COPY.changedTitle}</strong>
          <p>{GRANTS_COPY.changedText}</p>
          <button
            type="button"
            className="primary"
            disabled={off}
            onClick={() => {
              reload();
              onSaved();
            }}
          >
            {GRANTS_COPY.reloadChanged}
          </button>
        </div>
      ) : null}
      {reloadFailed ? <FailureBox failure={readFailure} retry={{ name: RETRY_NAMES.grants, run: reload }} /> : null}
      <h3>{USERS_COPY.assigned}</h3>
      {answer.disabled ? <p className="access-reason">{GRANTS_COPY.disabled}</p> : null}
      {answer.sources.length === 0 ? (
        <p>{GRANTS_COPY.noSources}</p>
      ) : (
        <ul>
          {answer.sources.map((source) => {
            const shown = shownOf(source);
            return (
              <SourceRow
                key={source.sourceId}
                source={source}
                shown={shown}
                answer={answer}
                off={off}
                onHeld={(held) => set(source.sourceId, (ticks) => (held ? { ...ticks, held } : { held }))}
                onSensitive={(sensitive) => set(source.sourceId, (ticks) => ({ ...ticks, sensitive }))}
              />
            );
          })}
        </ul>
      )}
      {answer.keptElsewhere ? <p className="access-reason">{GRANTS_COPY.keptElsewhere}</p> : null}
      <RoleLine answer={answer} />
      {answer.preview === undefined ? null : (
        <section className="access-preview" aria-label={GRANTS_COPY.preview}>
          <h4>{GRANTS_COPY.preview}</h4>
          <p className="access-preview-value">{answer.preview.email}</p>
          <p className="access-preview-value">{answer.preview.phone}</p>
          <p>{GRANTS_COPY.masked}</p>
          <p>{GRANTS_COPY.madeUp}</p>
        </section>
      )}
      <p className="access-versioned">{GRANTS_COPY.versioned}</p>
      {notice === undefined || notice.kind === 'changed' ? null : notice.kind === 'refused' ? (
        <p role="alert">{notice.text}</p>
      ) : reading ? null : (
        // these lines speak of what is stored, so they wait for it to be read
        <p role="status">{GRANTS_COPY[notice.kind]}</p>
      )}
      {failed === undefined ? null : <FailureNotice failure={failed} prefix={GRANTS_COPY.notSaved} />}
      <div className="access-actions">
        {stale ? (
          <button type="button" className="primary" disabled={off} onClick={readAgain}>
            {GRANTS_COPY.reload}
          </button>
        ) : (
          <button type="button" className="primary" disabled={off || changedElsewhere || changes.length === 0} onClick={() => void save()}>
            {saving ? GRANTS_COPY.saving : GRANTS_COPY.save}
          </button>
        )}
        <button type="button" className="secondary" onClick={onClose}>
          {GRANTS_COPY.cancel}
        </button>
      </div>
    </>
  );
}

interface Props {
  readonly user: DirectoryUser;
  readonly mode: AdminUsersResponse['mode'];
  readonly onClose: () => void;
  readonly onSaved: () => void;
  readonly onOwnAccess: (kind: OwnAccess) => void;
}

/** The access of one person: who they are, to read, and the sources they may read, to change. */
export function AccessDrawer({ user, mode, onClose, onSaved, onOwnAccess }: Props) {
  return (
    <SidePanel title={USERS_COPY.viewAccess} closeLabel={USERS_COPY.close} focusKey={user.id} className="access-panel" onClose={onClose}>
      <div className="access-drawer-body">
        <div className="access-drawer-person">
          <p className="access-drawer-name">{user.name}</p>
          <p>{user.email ?? USERS_COPY.noEmail}</p>
          <p>{IDENTITY_LINES[mode]}</p>
        </div>
        <dl className="access-drawer-role">
          <dt>{USERS_COPY.role}</dt>
          <dd>{roleName(user.role)}</dd>
        </dl>
        <GrantEditor key={user.id} userId={user.id} onClose={onClose} onSaved={onSaved} onOwnAccess={onOwnAccess} />
      </div>
    </SidePanel>
  );
}
