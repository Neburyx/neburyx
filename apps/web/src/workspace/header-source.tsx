import { SourceStatusText, sourceStatusOf } from '../shell/source-status-text.js';
import { useCurrentSource } from '../shell/use-current-source.js';

export function HeaderSource() {
  const { current, showsSyntheticBadge } = useCurrentSource();
  if (current === undefined) return null;
  return (
    <>
      {/* the tip holds the whole status, as a narrow header lets go of the state and then of the end of the alias */}
      <section aria-label="Source" className="header-source" title={sourceStatusOf(current)}>
        <SourceStatusText current={current} parts />
      </section>
      {showsSyntheticBadge ? <span className="header-badge">Synthetic data</span> : null}
    </>
  );
}
