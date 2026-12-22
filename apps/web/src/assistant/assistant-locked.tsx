import { Link } from 'react-router';
import { INVESTIGATIONS_PATH } from '../shell/navigation.js';
import { PageHeading } from '../shell/page-heading.js';
import { PageFrame } from '../shell/page-shell.js';
import { ASSISTANT_COPY } from './copy.js';

/** What the Assistant's page shows a person whose role may not use AI features (frame N4): why, whom to ask and the way back. */
export function AssistantLockedPage() {
  return (
    <PageFrame>
      <section className="assistant-locked">
        <PageHeading title={ASSISTANT_COPY.title} source={null} tag={ASSISTANT_COPY.lockedTag} />
        <div className="assistant-locked-card">
          <h2>
            <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
              <rect x="2.5" y="5.5" width="7" height="5" rx="1" />
              <path d="M4 5.5V4a2 2 0 0 1 4 0v1.5" />
            </svg>
            {ASSISTANT_COPY.lockedTitle}
          </h2>
          <p>{ASSISTANT_COPY.lockedBody}</p>
          <div className="empty-state-actions">
            <Link className="secondary" to={INVESTIGATIONS_PATH}>
              {ASSISTANT_COPY.lockedBack}
            </Link>
          </div>
        </div>
      </section>
    </PageFrame>
  );
}
