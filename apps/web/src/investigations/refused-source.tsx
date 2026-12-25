import { useEffect, useId, useRef } from 'react';
import { useNavigate } from 'react-router';
import { PAGE_TITLE } from '../investigations-page/copy.js';
import { INVESTIGATIONS_PATH } from '../shell/navigation.js';
import { PageHeading } from '../shell/page-heading.js';
import { PageFrame } from '../shell/page-shell.js';
import { BACK_TO_OVERSIGHT, REFUSED_SOURCE_TITLE, refusedSourceText } from './messages.js';
import type { OversightRow } from './oversight-row.js';

/** An investigation of the oversight list whose source is no longer granted to the person who asked for it: the one refusal that says why. */
export function RefusedSource({ row, synthetic }: { readonly row: OversightRow; readonly synthetic: boolean }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const navigate = useNavigate();
  useEffect(() => heading.current?.focus(), []);
  return (
    <PageFrame section={INVESTIGATIONS_PATH}>
      <section className="investigations-page" aria-labelledby={titleId}>
        <PageHeading title={PAGE_TITLE} source={{ alias: row.sourceAlias, synthetic, bare: true }} />
        <div className="refused-source">
          <h2 ref={heading} id={titleId} tabIndex={-1} className="refused-source-title">
            <svg aria-hidden="true" className="refused-source-lock" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1">
              <rect x="2.5" y="5.5" width="7" height="5" rx="1" />
              <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" />
            </svg>
            {REFUSED_SOURCE_TITLE}
          </h2>
          <p className="refused-source-text">{refusedSourceText(row.title, row.caseRef, row.sourceAlias)}</p>
          <button type="button" className="secondary" onClick={() => void navigate(`${INVESTIGATIONS_PATH}?oversight=1`, { replace: true })}>
            {BACK_TO_OVERSIGHT}
          </button>
        </div>
      </section>
    </PageFrame>
  );
}
