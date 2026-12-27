import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { Investigation, InvestigationListItem } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { isSourceChanged, readOnlyOf, type InvestigationStatus } from '../state/investigation-state.js';
import { begin, observe, type Observed, type Ticket } from '../lifecycle/refresh-record.js';
import { EXPLORE_PATH } from '../shell/navigation.js';
import { ActionMenu, type ActionMenuItem } from '../lifecycle/action-menu.js';
import { lifecycleActionsOf } from '../lifecycle/menu-items.js';
import { DeleteInvestigationDialog } from '../lifecycle/delete-dialog.js';
import { investigationDeleted } from '../lifecycle/copy.js';
import { RenameDialogView } from '../lifecycle/rename-dialog.js';
import { utcDateTime } from '../views/format.js';
import { messageOf } from '../lifecycle/status-flow.js';
import { useViewOnlyWhenProvided } from '../shell/shell-data.js';
import { OPEN, ROW_MENU_BUTTON, ROW_MENU_LABEL, rowLeft } from './copy.js';

const TARGET_OF: Readonly<Record<'reopen' | 'close' | 'archive', InvestigationStatus>> = { reopen: 'open', close: 'closed', archive: 'archived' };

export interface RowMenuProps {
  readonly item: InvestigationListItem;
  readonly client: ApiClient;
  /** The status the list is filtered to: a row that changes status leaves the list. */
  readonly statusFilter: InvestigationStatus;
  readonly onChanged: (item: InvestigationListItem) => void;
  readonly onLeft: (item: InvestigationListItem, note: string) => void;
  readonly onNotice: (failure: ApiFailure | undefined) => void;
  /** The investigation was deleted from this row: it leaves the list, and the note says until when it can be restored. */
  readonly onDeleted: (item: InvestigationListItem, note: string) => void;
  /** The investigation is not there to delete (deleted or purged elsewhere): it leaves the list. */
  readonly onGone: (item: InvestigationListItem) => void;
  /** The list may be out of date (the row changed elsewhere): read it again. */
  readonly onStale: () => void;
  /** The titles typed and not sent, by investigation: a row covered or read again takes its menu down, and its dialog comes back with it. */
  readonly renames: Map<string, string>;
}

/** The "···" menu of one row: Open, then what the investigation's status allows (Rename, Close, Reopen, Archive), and Delete; a change shows on the row from the server's answer. */
export function RowMenu({ item, client, statusFilter, onChanged, onLeft, onNotice, onDeleted, onGone, onStale, renames }: RowMenuProps) {
  const navigate = useNavigate();
  const workspace = useClientStateWhenProvided();
  const viewOnly = useViewOnlyWhenProvided();
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(() => renames.has(item.id));
  const [deleting, setDeleting] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const busyNow = useRef(false);

  // focus returns once the dialog is gone: while it is open the page behind it is inert and cannot take focus
  const dialogOpen = renaming || deleting;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !dialogOpen && button.current?.isConnected === true) button.current.focus();
    wasOpen.current = dialogOpen;
  }, [dialogOpen]);

  // the investigation on screen in the workspace, when it is this one, takes what the server answered as any other writer of its record does
  const startedAt = (): Ticket | undefined => (workspace === undefined ? undefined : begin(workspace));
  const keepWorkspaceRecord = (investigation: Investigation, ticket: Ticket | undefined): void => {
    if (workspace !== undefined && ticket !== undefined) observe(workspace, ticket, item.id, investigation);
  };

  const refresh = async (): Promise<Observed> => {
    const ticket = startedAt();
    const read = await client.getInvestigation(item.id);
    if (!read.ok) return 'failed';
    const { investigation } = read.value;
    keepWorkspaceRecord(investigation, ticket);
    if (investigation.status === statusFilter) onChanged({ ...item, ...investigation });
    else onLeft({ ...item, ...investigation }, rowLeft(investigation.title, investigation.status));
    return 'applied';
  };

  const move = async (target: InvestigationStatus): Promise<void> => {
    if (busyNow.current) return;
    busyNow.current = true;
    setBusy(true);
    onNotice(undefined);
    const ticket = startedAt();
    const result = await client.changeInvestigationStatus(item.id, target, item.version);
    busyNow.current = false;
    setBusy(false);
    if (!result.ok) {
      onNotice(result.failure);
      if (result.failure.code === 'CONFLICT') await refresh();
      return;
    }
    const { investigation } = result.value;
    keepWorkspaceRecord(investigation, ticket);
    const next = { ...item, title: investigation.title, status: investigation.status, version: investigation.version };
    if (investigation.status === statusFilter) onChanged(next);
    else onLeft(next, rowLeft(investigation.title, investigation.status));
  };

  const items: readonly ActionMenuItem[] = [
    { id: 'open', label: OPEN, disabled: false, run: (close) => (close(false), void navigate(`${EXPLORE_PATH}/${item.id}`)) },
    ...lifecycleActionsOf(item.status, busy, isSourceChanged(item.sourceState), viewOnly).map((action) => ({
      ...action,
      run: (close: (restoreFocus: boolean) => void) => {
        if (action.id === 'rename') {
          close(false);
          setRenaming(true);
          return;
        }
        if (action.id === 'delete') {
          close(false);
          setDeleting(true);
          return;
        }
        close(true);
        void move(TARGET_OF[action.id]);
      },
    })),
  ];

  return (
    <>
      <ActionMenu buttonRef={button} buttonLabel={ROW_MENU_BUTTON(item.title)} menuLabel={ROW_MENU_LABEL(item.title)} items={items} align="end" />
      {renaming && !viewOnly ? (
        <RenameDialogView
          client={client}
          target={{ id: item.id, title: item.title, version: item.version, readOnly: readOnlyOf(item.status, item.sourceState) }}
          onRenamed={(renamed, ticket) => {
            keepWorkspaceRecord(renamed, ticket);
            onChanged({ ...item, title: renamed.title, version: renamed.version });
          }}
          begin={() => (workspace === undefined ? { turn: 0, opened: 0 } : begin(workspace))}
          refresh={refresh}
          onReadOnlyRefusal={() => void refresh()}
          onClose={() => setRenaming(false)}
          draft={{
            value: renames.get(item.id),
            keep: (value) => (value === undefined ? void renames.delete(item.id) : void renames.set(item.id, value)),
            saved: (sent) => void (renames.get(item.id) === sent && renames.delete(item.id)),
          }}
        />
      ) : null}
      {deleting && !viewOnly ? (
        <DeleteInvestigationDialog
          target={{ id: item.id, version: item.version }}
          send={(target) => client.deleteInvestigation(target.id, target.version)}
          onDeleted={(answer) => onDeleted(item, investigationDeleted(utcDateTime(answer.purgeAfter)))}
          onGone={() => onGone(item)}
          onConflict={onStale}
          refresh={() => {
            onStale();
            return Promise.resolve<Observed>('applied');
          }}
          onClose={() => setDeleting(false)}
        />
      ) : null}
    </>
  );
}
