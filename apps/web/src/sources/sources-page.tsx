import { useState } from 'react';
import { useLocation } from 'react-router';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { FailureNotice, offersRetry } from '../failure-notice.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, retainedFailure, useShellData } from '../shell/shell-data.js';
import { COPY } from './copy.js';
import { useExcerpts } from './excerpts-context.js';
import { SourceDetail } from './source-detail.js';
import { SourceList } from './source-list.js';

function Body({ opening }: { readonly opening: string }) {
  const { sources, reloadSources } = useShellData();
  const requested: unknown = useLocation().state;
  const initial = typeof requested === 'object' && requested !== null && 'sourceId' in requested && typeof requested.sourceId === 'string' ? requested.sourceId : undefined;
  const [selectedId, select] = useState(initial);
  const answer = answeredData(sources);
  const failure = retainedFailure(sources);

  if (answer === undefined) {
    if (failure === undefined) return <p role="status">{COPY.loadingSources}</p>;
    return (
      <div className="sources-failure">
        <p>{COPY.couldNotRead}</p>
        <FailureNotice failure={failure} />
        {offersRetry(failure) ? (
          <button type="button" className="secondary" onClick={reloadSources}>
            {COPY.tryAgain}
          </button>
        ) : null}
      </div>
    );
  }
  const items = answer.items;
  const selected = items.find((item) => item.id === selectedId) ?? items[0];
  if (selected?.id !== selectedId) select(selected?.id);
  return (
    <>
      {failure === undefined ? null : <FailureBox failure={failure} layout="row" retry={{ name: RETRY_NAMES.sources, run: reloadSources }} />}
      {selected === undefined ? (
        <p>{COPY.noSources}</p>
      ) : (
        <div className="sources-layout">
          <SourceList items={items} selectedId={selected.id} onSelect={select} />
          <SourceDetail source={selected} opening={opening} />
        </div>
      )}
    </>
  );
}

export function SourcesPage() {
  const excerpts = useExcerpts();
  const [opening] = useState(excerpts.newOpening);
  return (
    <section className="sources-page">
      <PageHeading title={COPY.title} description={COPY.description} />
      <Body opening={opening} />
    </section>
  );
}
