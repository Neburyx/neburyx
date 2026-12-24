import { BANNER_REGION_CLASS } from '../banner/status-banner.js';
import { OVERSIGHT_BANNER_CHIP, OVERSIGHT_BANNER_HEADLINE, OVERSIGHT_BANNER_LABEL, OVERSIGHT_BANNER_TEXT } from '../lifecycle/copy.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';

const useOversightRecord = (): boolean => useStoreSelector(useClientState().investigation, (held) => held.record?.oversight === true);

/** Says, on every showing of another person's investigation, that it is read-only and that the open is audited. It is not the standing banner, so no other banner takes its place. */
export function OversightBanner() {
  if (!useOversightRecord()) return null;
  return (
    <div className={BANNER_REGION_CLASS}>
      <section className="status-banner status-banner--neutral status-banner--state" aria-label={OVERSIGHT_BANNER_LABEL}>
        <span className="status-banner-chip status-banner-chip--accent">{OVERSIGHT_BANNER_CHIP}</span>
        <div className="status-banner-message">
          <p className="status-banner-headline">{OVERSIGHT_BANNER_HEADLINE}</p>
          <p className="status-banner-text">{OVERSIGHT_BANNER_TEXT}</p>
        </div>
      </section>
    </div>
  );
}

/** Says the banner once to a screen reader. It is on the page before there is anything to say, and after the banner of the workspace, so that the order of the announcements stays theirs. */
export function OversightAnnouncer() {
  const oversight = useOversightRecord();
  return (
    <div aria-live="polite" aria-atomic="true" className="visually-hidden">
      {oversight ? `${OVERSIGHT_BANNER_HEADLINE}. ${OVERSIGHT_BANNER_TEXT}` : null}
    </div>
  );
}
