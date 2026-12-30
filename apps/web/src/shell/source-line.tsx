import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import { peopleSignIn } from '../session/identity-mode.js';
import { NO_SOURCE_GRANTED } from '../sign-in/copy.js';
import { answeredData, retainedFailure, useShellData } from './shell-data.js';
import { SourceStatusText } from './source-status-text.js';
import { useCurrentSource } from './use-current-source.js';

const UNAVAILABLE = 'Unavailable · ';

export function SourceLine({ overview = false }: { readonly overview?: boolean }) {
  const { me, sources, reloadSources } = useShellData();
  const { current } = useCurrentSource(overview);
  const failure = retainedFailure(sources);
  const person = answeredData(me);
  // the sources read earlier can still name one whose grant has since been removed
  const notGranted = person !== undefined && peopleSignIn(person.identityMode) && person.sources.length === 0;
  if (overview && !notGranted && current === undefined && failure !== undefined) return null;

  return (
    <section aria-label="Source">
      {notGranted ? (
        <p>
          <span aria-hidden="true">● </span>
          {NO_SOURCE_GRANTED}
        </p>
      ) : current === undefined ? (
        failure === undefined ? <p role="status">Loading</p> : null
      ) : (
        <SourceStatusText current={current} reason={false} />
      )}
      {overview || failure === undefined ? null : <FailureBox failure={failure} {...(failure.code === 'NETWORK_UNAVAILABLE' ? { prefix: UNAVAILABLE } : {})} retry={{ name: RETRY_NAMES.sources, run: reloadSources }} />}
    </section>
  );
}
