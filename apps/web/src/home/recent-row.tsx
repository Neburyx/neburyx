import { Link } from 'react-router';
import type { InvestigationListItem, SourceProfile, SourceSummary } from '@neburyx/contracts';
import { legendGlyph } from '../workspace/legend-panel.js';
import { EXPLORE_PATH } from '../shell/navigation.js';
import { REMOVED_CHIP, REPOINTED_CHIP } from '../lifecycle/copy.js';
import { CASE_REFERENCE_LABEL, LAST_EDITED, savedBadge, sourceStateNote, UNSAVED } from './copy.js';
import { relativeTime, utcClock, utcMoment } from './relative-time.js';
import { reasonBesideState } from '../shell/current-source.js';

function sourceNote(item: InvestigationListItem, source: SourceSummary | undefined): string | undefined {
  if (item.sourceState !== 'available') return undefined;
  if (source === undefined || source.state === 'connected') return undefined;
  return sourceStateNote(source.state, reasonBesideState(source));
}

function Entity({ item, profile }: { readonly item: InvestigationListItem; readonly profile: SourceProfile | undefined }) {
  const start = item.startingEntity;
  if (start === null) return null;
  const type = profile?.entityTypes.find((candidate) => candidate.type === start.entityType);
  return (
    <span className="recent-entity">
      <img src={legendGlyph(type?.icon ?? 'generic')} alt="" className="recent-glyph" />
      {type?.keyed === true ? null : <span>{start.stableId}</span>}
      <span className="recent-type">{type?.displayName ?? start.entityType}</span>
    </span>
  );
}

export function RecentRow({ item, now, source, profile }: { readonly item: InvestigationListItem; readonly now: number; readonly source: SourceSummary | undefined; readonly profile: SourceProfile | undefined }) {
  const note = sourceNote(item, source);
  return (
    <li className="recent-row">
      <div className="recent-main">
        <Link to={`${EXPLORE_PATH}/${item.id}`}>{item.title}</Link>
        <span className="badge">{item.save.state === 'saved' ? savedBadge(utcClock(item.save.savedAt)) : UNSAVED}</span>
        {item.sourceState === 'available' ? null : <span className="badge">{item.sourceState === 'repointed' ? REPOINTED_CHIP : REMOVED_CHIP}</span>}
      </div>
      <Entity item={item} profile={profile} />
      {item.caseRef === null ? null : (
        <span className="recent-case">
          <span className="recent-label">{profile?.vocabulary.caseRef ?? CASE_REFERENCE_LABEL}</span> {item.caseRef}
        </span>
      )}
      <span className="recent-source">{item.sourceAlias}</span>
      <span className="recent-time">
        {LAST_EDITED}{' '}
        <time dateTime={item.lastEditedAt} title={utcMoment(item.lastEditedAt)}>
          {relativeTime(item.lastEditedAt, now)}
        </time>
      </span>
      {note === undefined ? null : (
        <span className="recent-note" title={note}>
          {note}
        </span>
      )}
    </li>
  );
}
