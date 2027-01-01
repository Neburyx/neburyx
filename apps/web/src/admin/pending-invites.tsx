import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AdminInviteRow } from '@neburyx/contracts';
import type { ApiFailure } from '../api/client.js';
import { useApiClient } from '../api/client-context.js';
import { boundedRead } from '../api/read-wait.js';
import { useRequest } from '../api/use-request.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { ConfirmDialog } from '../lifecycle/confirm-dialog.js';
import { messageOf } from '../lifecycle/status-flow.js';
import { FailureBox } from '../failure-box.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { AdminTabs, type AdminViews } from './admin-tabs.js';
import { useReadAgain } from './use-read-again.js';
import { INVITE_COPY, PENDING_COPY } from './invites-copy.js';
import './invite-user.css';
import { USERS_COPY, roleName } from './users-copy.js';

function When({ at, prefix }: { readonly at: string; readonly prefix?: string }) {
  const [date, time] = formatUtcUnzoned(Date.parse(at)).split(', ');
  return (
    <time dateTime={at}>
      <span className="admin-user-source">{prefix ?? date}</span>
      <span className="admin-user-source">{prefix === undefined ? `${time?.slice(0, 5)} UTC` : date}</span>
    </time>
  );
}

const nameOf = (invite: AdminInviteRow): string => invite.email ?? invite.signInName;

const UNEXPECTED = { ok: false, failure: { code: 'UNEXPECTED_FAILURE' } } as const;

/** The answers that say the invite is as it was: the dialog stays and says so. */
const UNCHANGED: ReadonlySet<ApiFailure['code']> = new Set<ApiFailure['code']>(['AUDIT_UNAVAILABLE', 'RATE_LIMITED']);

/** Asks before an invite is taken back. A refusal that says the invite is no longer open closes the dialog and is said on the list. */
function RevokeDialog({ invite, onClose, onSettled }: { readonly invite: AdminInviteRow; readonly onClose: () => void; readonly onSettled: (said: string) => void }) {
  const client = useApiClient();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const { refuseAdminRead } = useShellData();
  const revoke = async () => {
    setBusy(true);
    setProblem(undefined);
    const result = await boundedRead((own) => client.revokeAdminInvite(invite.id, own)).catch(() => UNEXPECTED);
    setBusy(false);
    if (result.ok) return onSettled(PENDING_COPY.revoked(nameOf(invite)));
    const { failure } = result;
    if (failure.code === 'CONFLICT' || failure.code === 'NOT_FOUND') return onSettled(messageOf(failure));
    if (failure.code === 'ACCESS_DENIED' || failure.code === 'UNAUTHENTICATED') return refuseAdminRead?.(failure);
    if (UNCHANGED.has(failure.code)) return setProblem(messageOf(failure));
    // it may have been revoked or not: the list says which
    onSettled(PENDING_COPY.unanswered);
  };
  return (
    <ConfirmDialog
      title={PENDING_COPY.revokeAsk}
      confirmLabel={PENDING_COPY.revokeTitle}
      dialogClassName="sheet rename-dialog confirm-dialog invite-revoke-dialog"
      busyLabel={PENDING_COPY.revoking}
      busy={busy}
      canConfirm
      initialFocus="cancel"
      lockWhileBusy
      onConfirm={() => void revoke()}
      onClose={onClose}
      {...(problem === undefined ? {} : { message: problem })}
    >
      <p>{PENDING_COPY.revokeEffect(nameOf(invite))}</p>
      <p className="invite-recorded">{PENDING_COPY.revokeRecorded}</p>
    </ConfirmDialog>
  );
}

function Row({ invite, onRevoke }: { readonly invite: AdminInviteRow; readonly onRevoke: (opener: HTMLButtonElement) => void }) {
  return (
    <tr>
      <th scope="row">{nameOf(invite)}</th>
      <td>{roleName(invite.role)}</td>
      <td>
        <span className="invite-sender">{invite.issuer.kind === 'host' ? PENDING_COPY.host : invite.issuer.name}</span>
      </td>
      <td>{invite.expired ? <When at={invite.expiresAt} prefix={PENDING_COPY.expired} /> : <When at={invite.expiresAt} />}</td>
      <td>{invite.usedAt === null ? PENDING_COPY.unused : <When at={invite.usedAt} />}</td>
      <td>
        {invite.usedAt !== null ? (
          <span className="admin-user-email">{PENDING_COPY.used}</span>
        ) : invite.expired ? null : (
          <button type="button" className="secondary" aria-label={`${PENDING_COPY.revoke} the invite for ${nameOf(invite)}`} onClick={(event) => onRevoke(event.currentTarget)}>
            {PENDING_COPY.revoke}
          </button>
        )}
      </td>
    </tr>
  );
}

interface PageProps {
  readonly cursor: string | undefined;
  /** True for a page reached by Next or Previous: its first control takes the focus. */
  readonly paged: boolean;
  readonly previous: (() => void) | undefined;
  readonly advance: (cursor: string) => void;
  readonly restart: () => void;
  readonly views: AdminViews;
  readonly onOpen: (count: number) => void;
  readonly onInvite: () => void;
  readonly after: number;
  /** What the last revoke came to; held above, since the list may begin again under it. */
  readonly said: string | undefined;
  readonly setSaid: (said: string | undefined) => void;
}

function Page({ cursor, paged, previous, advance, restart, views, onOpen, onInvite, after, said, setSaid }: PageProps) {
  const client = useApiClient();
  const load = useCallback((signal: AbortSignal) => boundedRead((own) => client.getAdminInvites(cursor, own), signal), [client, cursor]);
  const { state, reload } = useRequest(load);
  const { reloadMe, refuseAdminRead } = useShellData();
  const [revoking, setRevoking] = useState<AdminInviteRow>();
  const opener = useRef<HTMLButtonElement | null>(null);
  const inviteButton = useRef<HTMLButtonElement>(null);
  const answer = answeredData(state);
  const failure = retainedFailure(state);
  const refused = failure?.code === 'ACCESS_DENIED' || failure?.code === 'UNAUTHENTICATED';
  useLayoutEffect(() => {
    if (failure !== undefined && refused) refuseAdminRead?.(failure);
  }, [failure, refused, refuseAdminRead]);
  const open = answer?.open.value;
  useEffect(() => {
    if (open !== undefined) onOpen(open);
  }, [open, onOpen]);
  const controls = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!paged || focused.current || answer === undefined) return;
    focused.current = true;
    controls.current?.querySelector<HTMLElement>('tbody button, .admin-users-pages button')?.focus();
  }, [paged, answer]);
  // the last invite of a later page was revoked or aged out: the list begins again, not "no invites"
  const emptied = previous !== undefined && answer?.items.length === 0;
  useEffect(() => {
    if (emptied) restart();
  }, [emptied, restart]);
  // nothing of an earlier answer stays once the person is refused or their access has changed
  // where the deployment no longer keeps invites the route is not there, and the rows go too
  const changed = failure?.code === 'NOT_FOUND' || (failure?.code === 'CONFLICT' && 'details' in failure && failure.details?.reason === 'read-access-changed');
  // after a change of access a plain read would draw the old rows again while it runs
  useReadAgain(after, changed ? reloadMe : reload);
  if (failure?.code === 'CURSOR_INVALIDATED') {
    return (
      <>
        <AdminTabs {...views} />
        <p role="alert">{PENDING_COPY.changed}</p>
        <button type="button" className="secondary" onClick={restart}>
          {USERS_COPY.startAgain}
        </button>
      </>
    );
  }
  if (failure !== undefined && (refused || changed || answer === undefined)) {
    return (
      <>
        <AdminTabs {...views} />
        <FailureBox failure={failure} retry={{ name: RETRY_NAMES.invites, run: refused || changed ? reloadMe : reload }} />
      </>
    );
  }
  const next = answer?.nextCursor ?? null;
  return (
    <div className="admin-users-page" ref={controls}>
      <div className="admin-users-toolbar">
        <AdminTabs {...views} />
        <button type="button" className="secondary" onClick={reload}>
          {PENDING_COPY.refresh}
        </button>
        <button ref={inviteButton} type="button" className="primary" onClick={onInvite}>
          {INVITE_COPY.open}
        </button>
      </div>
      {failure === undefined ? null : <FailureBox failure={failure} prefix={PENDING_COPY.refreshFailed} retry={{ name: RETRY_NAMES.invites, run: reload }} />}
      {state.phase === 'loading' ? <p role="status">{answer === undefined ? PENDING_COPY.loading : USERS_COPY.refreshing}</p> : null}
      {said === undefined ? null : <p role="status">{said}</p>}
      {answer === undefined ? null : answer.items.length === 0 ? (
        <p>{PENDING_COPY.none}</p>
      ) : (
        <section className="admin-user-list admin-invite-list">
          <table aria-label={PENDING_COPY.tab}>
            <thead>
              <tr>
                {PENDING_COPY.columns.map((column) => <th key={column} scope="col">{column}</th>)}
                <th scope="col" aria-label={PENDING_COPY.state} />
              </tr>
            </thead>
            <tbody>
              {answer.items.map((invite) => (
                <Row
                  key={invite.id}
                  invite={invite}
                  onRevoke={(button) => {
                    opener.current = button;
                    setSaid(undefined);
                    setRevoking(invite);
                  }}
                />
              ))}
            </tbody>
          </table>
        </section>
      )}
      {answer?.olderNotShown === true ? <p className="admin-user-line">{PENDING_COPY.older}</p> : null}
      {previous === undefined && next === null ? null : (
        <nav className="admin-users-pages" aria-label={USERS_COPY.pages}>
          {previous === undefined ? null : (
            <button type="button" className="secondary" onClick={previous}>
              {USERS_COPY.previous}
            </button>
          )}
          {next === null ? null : (
            <button type="button" className="secondary" onClick={() => advance(next)}>
              {USERS_COPY.next}
            </button>
          )}
        </nav>
      )}
      <p className="admin-user-line">{PENDING_COPY.links}</p>
      {revoking === undefined ? null : (
        <RevokeDialog
          invite={revoking}
          onClose={() => {
            setRevoking(undefined);
            opener.current?.focus();
          }}
          onSettled={(text) => {
            setRevoking(undefined);
            setSaid(text);
            // the row and its button leave with the next read
            inviteButton.current?.focus();
            reload();
          }}
        />
      )}
    </div>
  );
}

export function PendingInvites({ views, onOpen, onInvite, after }: Pick<PageProps, 'views' | 'onOpen' | 'onInvite' | 'after'>) {
  const [{ pages, moved }, setStack] = useState<{ readonly pages: readonly string[]; readonly moved: boolean }>({ pages: [], moved: false });
  const cursor = pages.at(-1);
  const [said, setSaid] = useState<string>();
  const restart = useCallback(() => setStack({ pages: [], moved: true }), []);
  return (
    <Page
      key={cursor ?? ''}
      cursor={cursor}
      paged={moved}
      previous={cursor === undefined ? undefined : () => setStack((held) => ({ pages: held.pages.slice(0, -1), moved: true }))}
      advance={(token) => setStack((held) => ({ pages: [...held.pages, token], moved: true }))}
      restart={restart}
      views={views}
      onOpen={onOpen}
      onInvite={onInvite}
      after={after}
      said={said}
      setSaid={setSaid}
    />
  );
}
