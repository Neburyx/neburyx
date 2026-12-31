import { MIN_AUDIT_RETENTION_DAYS, type AuditRetentionSetting } from '@neburyx/contracts';

const daysOf = (days: number): string => `${days} days`;

/** How long audit events are kept, and who decides it. */
export function RetentionCard({ retention }: { readonly retention: AuditRetentionSetting }) {
  const { days, origin, saved, savedUnreadable } = retention;
  return (
    <section className="ai-privacy-card" aria-labelledby="ai-retention-title">
      <h2 id="ai-retention-title">Retention</h2>
      {days === null ? (
        <p role="alert" className="ai-privacy-reason">
          The saved audit retention cannot be read, so nothing is removed by age. It can be set in the deployment settings.
        </p>
      ) : (
        <>
          <dl className="ai-privacy-retention">
            <dt>Audit events</dt>
            <dd>
              {daysOf(days)} (minimum {MIN_AUDIT_RETENTION_DAYS})
            </dd>
          </dl>
          {origin !== 'deployment' ? null : (
            <p className="ai-privacy-reason">
              Set in the deployment settings
              {savedUnreadable ? '. The value saved here cannot be read.' : saved === null ? '' : `. Saved here: ${daysOf(saved)}, which applies when the deployment setting is removed.`}
            </p>
          )}
        </>
      )}
    </section>
  );
}
