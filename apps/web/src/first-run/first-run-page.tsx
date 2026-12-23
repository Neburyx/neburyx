import { HELP_LINKS } from '../help/links.js';
import { HomeSearch } from '../home/home-search.js';
import { PageHeading } from '../shell/page-heading.js';
import { answeredData, useShellData } from '../shell/shell-data.js';
import { FIRST_RUN_COPY } from './copy.js';
import { demoCasesOf } from './demo-case.js';
import { EmptyState } from './empty-state.js';
import { GettingStarted } from './getting-started.js';
import { OpenDemoCase } from './open-demo-case.js';
import { SetupNote } from './setup-note.js';

export function FirstRunPage() {
  const shell = useShellData();
  const sources = answeredData(shell.sources)?.items ?? [];
  const noSignIn = answeredData(shell.me)?.identityMode === 'none';
  const demoCases = demoCasesOf(sources);
  // a demo source with no demo case has nothing to open by one button: it starts from a search, as any source does
  const searchOnly = demoCases.length === 0 && sources.some((source) => source.synthetic);
  const subtitle = sources.some((source) => source.synthetic) ? FIRST_RUN_COPY.subtitleWithDemo : FIRST_RUN_COPY.subtitleNone;
  return (
    <section className="first-run">
      <PageHeading title={FIRST_RUN_COPY.title} description={subtitle} source={null} {...(noSignIn ? { tag: FIRST_RUN_COPY.tag } : {})} />
      <div className="first-run-body">
        <EmptyState title={FIRST_RUN_COPY.emptyTitle} sentence={demoCases.length > 0 ? FIRST_RUN_COPY.sentenceWithDemo : searchOnly ? FIRST_RUN_COPY.sentenceWithSearch : FIRST_RUN_COPY.sentenceWithoutDemo} icon="icon-folder-search">
          {demoCases.map((entry) => (
            <OpenDemoCase key={entry.sourceId} entry={entry} label={FIRST_RUN_COPY.openDemoCase} offered={demoCases.length} className="primary" icon={<span className="icon icon-investigations" aria-hidden="true" />} />
          ))}
          {searchOnly ? <HomeSearch demoOnly /> : null}
          <a className="secondary" href={HELP_LINKS.installGuide} target="_blank" rel="noopener noreferrer">
            <span className="icon icon-sources" aria-hidden="true" />
            {FIRST_RUN_COPY.connect}
          </a>
        </EmptyState>
        <SetupNote />
        <GettingStarted />
      </div>
    </section>
  );
}
