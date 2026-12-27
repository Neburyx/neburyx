import { useEffect, useRef, type MouseEvent } from 'react';
import { Link } from 'react-router';
import type { InvestigationListItem, SourceProfile } from '@neburyx/contracts';
import { legendGlyph } from '../workspace/legend-panel.js';
import { EXPLORE_PATH } from '../shell/navigation.js';
import { CASE_REFERENCE_LABEL } from '../home/copy.js';
import { utcDateTime } from '../views/format.js';
import { REMOVED_CHIP, REPOINTED_CHIP } from '../lifecycle/copy.js';
import { COLUMN_ACTIONS, COLUMN_COUNTS, COLUMN_COUNTS_LOADED, COLUMN_EDITED, COLUMN_ENTITY, COLUMN_OWNER, COLUMN_SOURCE, COLUMN_TITLE, COUNTS_NOT_AVAILABLE, OPEN, OPEN_READ_ONLY, TABLE_CAPTION } from './copy.js';
import { labelOf, type Labels } from './use-row-labels.js';
import { isOversightRow, NO_ROW_LEFT, type InvestigationList, type ListRow } from './use-investigation-list.js';
import { HeldSource } from '../access/held-notice.js';
import { bySource } from '../access/list-held.js';
import { handOverRow } from '../investigations/oversight-row.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { useClientState } from '../state/context.js';
import { oversightPathOf } from '../shell/navigation.js';
import { RowMenu, type RowMenuProps } from './row-menu.js';

const STATUS_CHIPS = { closed: 'Closed', archived: 'Archived' } as const;
const SOURCE_CHIPS = { repointed: REPOINTED_CHIP, removed: REMOVED_CHIP } as const;

function Entity({ item, profile, labels }: { readonly item: ListRow; readonly profile: SourceProfile | undefined; readonly labels: Labels }) {
  const start = item.startingEntity;
  if (start === null) return null;
  const type = profile?.entityTypes.find((candidate) => candidate.type === start.entityType);
  const label = labelOf(labels, item);
  return (
    <div className="investigations-entity">
      <img src={legendGlyph(type?.icon ?? 'generic')} alt="" className="investigations-glyph" />
      <span className="investigations-entity-text">
        <span className="investigations-entity-label" title={label}>
          {label ?? ''}
        </span>
        <span className="investigations-entity-type">{type?.displayName ?? start.entityType}</span>
      </span>
    </div>
  );
}

/** Stands where the rows of one source that may not be drawn now stood. */
export function CoveredRow({ columns, name, onRetry }: { readonly columns: number; readonly name: string | undefined; readonly onRetry: () => void }) {
  return (
    <tr>
      <td colSpan={columns}>
        <HeldSource name={name} onRetry={onRetry} />
      </td>
    </tr>
  );
}

export interface InvestigationsTableProps extends Pick<RowMenuProps, 'onChanged' | 'onLeft' | 'onNotice' | 'client' | 'statusFilter' | 'onDeleted' | 'onGone' | 'onStale' | 'renames'> {
  readonly items: readonly ListRow[];
  readonly profiles: ReadonlyMap<string, SourceProfile>;
  readonly labels: Labels;
  readonly busy: boolean;
  /** Whether people sign in, so that each row says whose it is. */
  readonly owned: boolean;
  /** The rows whose words may be drawn now; the others are covered. */
  readonly held: Pick<InvestigationList, 'mayDraw' | 'reread'>;
  /** The row whose title link takes the focus, or `NO_ROW_LEFT` for the caption; cleared once taken. */
  readonly focusId: string | undefined;
  readonly onFocusTaken: () => void;
}

export function InvestigationsTable({ items, profiles, labels, busy, owned, held, focusId, onFocusTaken, ...menu }: InvestigationsTableProps) {
  const caption = useRef<HTMLTableCaptionElement>(null);
  const table = useRef<HTMLTableElement>(null);

  useEffect(() => {
    if (focusId === undefined) return;
    if (focusId === NO_ROW_LEFT) caption.current?.focus();
    else table.current?.querySelector<HTMLElement>(`a[data-investigation-link="${CSS.escape(focusId)}"]`)?.focus();
    onFocusTaken();
  }, [focusId, onFocusTaken]);

  const state = useClientState();
  const personId = answeredData(useShellData().me)?.principal.id;
  // a click that opens the address elsewhere hands nothing to this page
  const chosen = (item: ListRow, event: MouseEvent): void => {
    if (!isOversightRow(item) || item.access !== 'oversight' || item.sourceState === 'removed' || personId === undefined) return;
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) handOverRow(state, item.id, personId, item);
  };
  // nothing is counted for the oversight list, so it has no column for counts
  const oversight = items.some(isOversightRow);

  return (
    <div className="investigations-table-wrap">
      <table ref={table} className={['investigations-table', owned ? 'investigations-table-owned' : '', oversight ? 'investigations-table-oversight' : ''].filter(Boolean).join(' ')} aria-busy={busy ? true : undefined}>
        <caption ref={caption} tabIndex={-1} className="visually-hidden">
          {TABLE_CAPTION}
        </caption>
        <colgroup>
          <col className="investigations-col-title" />
          <col className="investigations-col-entity" />
          <col className="investigations-col-source" />
          <col className="investigations-col-edited" />
          {owned ? <col className="investigations-col-owner" /> : null}
          {oversight ? null : <col className="investigations-col-counts" />}
          <col className="investigations-col-actions" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">{COLUMN_TITLE}</th>
            <th scope="col">{COLUMN_ENTITY}</th>
            <th scope="col">{COLUMN_SOURCE}</th>
            <th scope="col">{COLUMN_EDITED}</th>
            {owned ? <th scope="col">{COLUMN_OWNER}</th> : null}
            {oversight ? null : (
              <th scope="col">
                {COLUMN_COUNTS}
                <span className="visually-hidden">{COLUMN_COUNTS_LOADED}</span>
              </th>
            )}
            <th scope="col">
              <span className="visually-hidden">{COLUMN_ACTIONS}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {bySource(items, (item) => item.sourceId, held.mayDraw).map(({ row: item, covered }) => {
            if (covered !== undefined) return <CoveredRow key={`covered:${covered.sourceId}`} columns={5 + (owned ? 1 : 0) + (oversight ? 0 : 1)} name={covered.rows[0]?.sourceAlias} onRetry={held.reread} />;
            const profile = profiles.get(item.sourceId);
            return (
              <tr key={item.id}>
                <td>
                  <div className="investigations-title">
                    {isOversightRow(item) ? (
                      <span>{item.title}</span>
                    ) : (
                      <Link to={`${EXPLORE_PATH}/${item.id}`} data-investigation-link={item.id}>
                        {item.title}
                      </Link>
                    )}
                    {item.status === 'open' ? null : <span className="badge">{STATUS_CHIPS[item.status]}</span>}
                    {item.sourceState === 'available' ? null : <span className="badge badge-caution">{SOURCE_CHIPS[item.sourceState]}</span>}
                  </div>
                  {item.caseRef === null ? null : (
                    <div className="investigations-case">
                      <span className="investigations-case-label">{profile?.vocabulary.caseRef ?? CASE_REFERENCE_LABEL}</span> {item.caseRef}
                    </div>
                  )}
                </td>
                <td>
                  <Entity item={item} profile={profile} labels={labels} />
                </td>
                <td>{item.sourceAlias}</td>
                <td>
                  <time dateTime={item.lastEditedAt}>{utcDateTime(item.lastEditedAt)}</time>
                </td>
                {owned ? <td>{item.owner?.name}</td> : null}
                {isOversightRow(item) ? null : (
                  <td>
                    {item.nodeCount === null || item.edgeCount === null ? (
                      <span className="visually-hidden">{COUNTS_NOT_AVAILABLE}</span>
                    ) : (
                      <span>
                        {item.nodeCount} / {item.edgeCount}
                      </span>
                    )}
                  </td>
                )}
                <td className="investigations-actions">
                  {isOversightRow(item) ? (
                    <Link to={item.access === 'oversight' ? oversightPathOf(item.id) : `${EXPLORE_PATH}/${item.id}`} onClick={(event) => chosen(item, event)} data-investigation-link={item.id}>
                      {item.access === 'oversight' ? OPEN_READ_ONLY : OPEN}
                      <span className="visually-hidden">: {item.title}</span>
                    </Link>
                  ) : (
                    <RowMenu item={item} {...menu} />
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
