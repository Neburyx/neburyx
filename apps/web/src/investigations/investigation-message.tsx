import { Link } from 'react-router';
import { PageHeading } from '../shell/page-heading.js';
import { PageFrame } from '../shell/page-shell.js';
import { AttemptedSource } from './attempted-source.js';
import { BACK_TO_HOME } from './messages.js';

/** The page shown in place of a workspace that has nothing to show. */
export function InvestigationMessage({ title, text, source, attempted, focused = false }: { readonly title: string; readonly text: string; readonly source: string | null; readonly attempted?: string | undefined; readonly focused?: boolean }) {
  return (
    <PageFrame>
      <section>
        <PageHeading title={title} description={text} source={source} focused={focused} />
        {attempted === undefined ? null : <AttemptedSource sourceId={attempted} />}
        <p>
          <Link to="/">{BACK_TO_HOME}</Link>
        </p>
      </section>
    </PageFrame>
  );
}
