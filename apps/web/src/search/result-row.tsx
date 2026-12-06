import { Fragment } from 'react';
import type { GraphNode, PrefixMatch, SourceProfile } from '@neburyx/contracts';
import { cutLabel, leftOutLabel, MATCHED_IN_START, shownTitle, titleCutLabel } from '../cut/cut-label.js';
import { SEARCH_COPY } from './copy.js';
import { summaryOf, summaryPartsOf } from './hit-summary.js';
import { useFocusOnMount } from './show-more.js';

type EntityTypeProfile = SourceProfile['entityTypes'][number];


/** `focus` asks for the row to take the focus when it is first drawn: the first hit of a page that Show more added. `searched` is the text the hit was found for and `prefixMatch` what the server says of a hit of the starts-with group: with both, a cut value the text starts is told as matched in its kept start. */
export function ResultRow({ node, type, busy, context, relationship, focus = false, searched, prefixMatch, onOpen }: { readonly node: GraphNode; readonly type: EntityTypeProfile | undefined; readonly busy: boolean; readonly context?: string; readonly relationship?: string; readonly focus?: boolean; readonly prefixMatch?: PrefixMatch | undefined; readonly searched?: string; readonly onOpen: (node: GraphNode) => void }) {
  const summary = summaryOf(node, type).join(' · ');
  const parts = summaryPartsOf(node, type);
  const cutParts = parts.filter((part) => part.cut !== undefined);
  const row = useFocusOnMount<HTMLLIElement>(focus);
  return (
    <li className="search-hit" ref={row} {...(focus ? { tabIndex: -1 } : {})}>
      <div className="search-hit-text">
        <span className="search-hit-type">{type?.displayName ?? node.display.type}</span>
        <strong>{shownTitle(node.display)}</strong>
        {node.display.truncated === undefined ? null : <span className="badge cut-chip">{titleCutLabel(node.display.truncated)}</span>}
        {summary === '' && cutParts.length === 0 ? null : cutParts.length === 0 ? (
          <span className="search-hit-summary">{summary}</span>
        ) : (
          <span className="search-hit-summary">
            {parts.map((part, at) => (
              <Fragment key={at}>
                {at === 0 ? null : ' · '}
                {part.leftOut === true ? null : part.text}
                {part.cut === undefined ? null : <span className="badge cut-chip">{part.leftOut === true ? leftOutLabel(part.cut) : cutLabel(part.cut)}</span>}
                {part.cut !== undefined && part.leftOut !== true && prefixMatch?.mode === 'prefix' && prefixMatch.matchedProperties.includes(part.key) && searched !== undefined && searched !== '' && part.text.replace(/…$/, '').startsWith(searched) ? <span className="cut-line">{MATCHED_IN_START(part.cut)}</span> : null}
              </Fragment>
            ))}
          </span>
        )}
        {relationship === undefined ? null : <span className="search-hit-relationship">{relationship}</span>}
        {context === undefined ? null : <span className="search-hit-context">{context}</span>}
      </div>
      <button type="button" className="link" aria-label={`${SEARCH_COPY.openInGraph}: ${shownTitle(node.display)}`} aria-disabled={busy} onClick={() => onOpen(node)}>
        {SEARCH_COPY.openInGraph}
      </button>
    </li>
  );
}
