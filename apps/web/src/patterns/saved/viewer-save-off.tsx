import { useId } from 'react';
import { RUN_COPY } from '../run/run-copy.js';
import { SAVED_COPY } from './saved-copy.js';

/** Save… off under a result that is not on the run screens, with the sentence that says why and describes it. */
export function ViewerSaveOff() {
  const line = useId();
  return (
    <>
      <div className="run-save">
        <button type="button" className="secondary" disabled aria-describedby={line}>
          {RUN_COPY.save}
        </button>
      </div>
      <p id={line} className="search-panel-note">
        {SAVED_COPY.viewerOnly}
      </p>
    </>
  );
}
