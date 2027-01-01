import { useId, useState } from 'react';
import type { AdminTeam } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import type { ApiResult } from '../api/client.js';
import { ConfirmDialog, type ConfirmDialogProps } from '../lifecycle/confirm-dialog.js';
import { useShellData } from '../shell/shell-data.js';
import { ChangedElsewhere } from './changed-elsewhere.js';
import { ROLE_COPY } from './role-copy.js';
import { sendTeamChange } from './team-change.js';
import { TEAMS_COPY } from './teams-copy.js';

const COPY = TEAMS_COPY.manage;

/** What the page says once a dialog is gone. */
export interface TeamNotice {
  readonly kind: 'saved' | 'gone' | 'unknown';
  readonly text: string;
}

interface Common {
  readonly onClose: () => void;
  readonly onSettled: (notice: TeamNotice) => void;
  /** Reads the list again, which gives the dialog the team as it is now. */
  readonly onReload: () => void;
  readonly reading: boolean;
}

interface ShellProps extends Common, Pick<ConfirmDialogProps, 'title' | 'confirmLabel' | 'busyLabel' | 'initialFocus' | 'children' | 'tone'> {
  /** The team as the list holds it now; undefined for a new one, null where the list no longer has it. */
  readonly team?: AdminTeam | null;
  readonly canConfirm: boolean;
  readonly send: (signal: AbortSignal) => Promise<ApiResult<unknown>>;
  readonly saved: string;
  readonly submit: { current: () => void };
}

function TeamDialog({ team, canConfirm, send, saved, submit, confirmLabel, children, onClose, onSettled, onReload, reading, ...dialog }: ShellProps) {
  const { reloadMe, refuseAdminRead } = useShellData();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** The version a change was refused for; the notice stays until the list holds another. */
  const [behind, setBehind] = useState<number>();
  const elsewhere = behind !== undefined && team?.version === behind;
  const ready = canConfirm && !elsewhere && team !== null && !reading;
  const confirm = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setProblem(undefined);
    const outcome = await sendTeamChange(send);
    setBusy(false);
    if (outcome.kind === 'saved') return onSettled({ kind: 'saved', text: saved });
    if (outcome.kind === 'gone' || outcome.kind === 'unknown') return onSettled({ kind: outcome.kind, text: COPY[outcome.kind] });
    if (outcome.kind === 'no-access') return refuseAdminRead?.(outcome.failure);
    if (outcome.kind === 'access-changed') {
      onClose();
      return reloadMe();
    }
    if (outcome.kind === 'elsewhere') return setBehind(team?.version);
    if (outcome.kind === 'refused') setProblem(outcome.text);
  };
  submit.current = () => void confirm();
  return (
    <ConfirmDialog
      {...dialog}
      confirmLabel={confirmLabel}
      busy={busy}
      canConfirm={ready}
      lockWhileBusy
      dialogClassName="sheet rename-dialog confirm-dialog admin-account-dialog"
      onConfirm={() => void confirm()}
      onClose={onClose}
      {...(problem === undefined ? {} : { message: problem })}
    >
      {children}
      {elsewhere ? <ChangedElsewhere className="admin-role-elsewhere" text={COPY.elsewhere} disabled={reading} onReload={onReload} /> : null}
      {team === null ? <p role="alert" className="rename-problem">{COPY.notOnPage}</p> : null}
      <p className="admin-dialog-recorded">{ROLE_COPY.recorded}</p>
    </ConfirmDialog>
  );
}

const nameAccepted = (name: string): boolean => [...name].length >= 1 && [...name].length <= 100 && !/\p{Cc}/u.test(name);

/** Asks for the name of a new team, or a new name for one. What is typed stays while the dialog is open. */
export function TeamNameDialog({ renaming, team, ...common }: Common & { readonly renaming: AdminTeam | undefined; readonly team: AdminTeam | null | undefined }) {
  const client = useApiClient();
  const [typed, setTyped] = useState(renaming?.name ?? '');
  const [submit] = useState(() => ({ current: () => {} }));
  const id = useId();
  const name = typed.trim();
  return (
    <TeamDialog
      {...common}
      {...(renaming === undefined ? {} : { team })}
      title={renaming === undefined ? COPY.createTitle : COPY.renameTitle(renaming.name)}
      confirmLabel={renaming === undefined ? COPY.createConfirm : COPY.renameConfirm}
      busyLabel={renaming === undefined ? COPY.createBusy : COPY.renameBusy}
      initialFocus="field"
      tone="primary"
      canConfirm={nameAccepted(name) && name !== team?.name}
      send={(signal) => (renaming === undefined ? client.postAdminTeam({ name }, signal) : client.putAdminTeam(renaming.id, { name, expectedVersion: team?.version ?? renaming.version }, signal))}
      saved={renaming === undefined ? COPY.created(name) : COPY.renamed(name)}
      submit={submit}
    >
      <div className="view-field">
        <label htmlFor={id}>{COPY.nameLabel}</label>
        <input
          id={id}
          type="text"
          autoComplete="off"
          value={typed}
          aria-describedby={`${id}-rule`}
          onChange={(event) => setTyped(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            submit.current();
          }}
        />
        <p id={`${id}-rule`} className="view-hint">{COPY.nameRule}</p>
      </div>
    </TeamDialog>
  );
}

/** Asks before a team is deleted, naming it: the name is not in the audit log afterwards. */
export function TeamDeleteDialog({ deleting, team, ...common }: Common & { readonly deleting: AdminTeam; readonly team: AdminTeam | null }) {
  const client = useApiClient();
  const [submit] = useState(() => ({ current: () => {} }));
  const shown = team ?? deleting;
  return (
    <TeamDialog
      {...common}
      team={team}
      title={COPY.deleteTitle(shown.name)}
      confirmLabel={COPY.deleteConfirm}
      busyLabel={COPY.deleteBusy}
      initialFocus="cancel"
      canConfirm
      send={(signal) => client.deleteAdminTeam(shown.id, shown.version, signal)}
      saved={COPY.deleted(shown.name)}
      submit={submit}
    >
      <p>{COPY.deleteCount(shown.name, shown.memberCount)}</p>
      <p>{COPY.deleteKeeps}</p>
    </TeamDialog>
  );
}
