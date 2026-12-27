import type { ReactNode } from 'react';
import type { GraphNode, PatternPreview } from '@neburyx/contracts';
import type { ApiClient } from '../../api/client.js';
import { failureView, maskedPropertiesOf, maskedRemedy, problemText } from '../copy.js';
import type { PreviewState } from './use-preview.js';
import { HeldUnavailable } from '../../access/held-notice.js';
import { RUN_COPY, boundsLine } from './run-copy.js';
import { accentPhrases } from '../accent-phrases.js';
import { SAVED_COPY } from '../saved/saved-copy.js';
import { StartChoice } from './start-choice.js';
import { AfterQuiet, useQuiet } from '../../waiting.js';

interface Props {
  readonly client: ApiClient;
  readonly sourceId: string;
  readonly sourceName: string;
  readonly mask: boolean;
  /** A policy holds the mask on for this person. */
  readonly maskLocked: boolean;
  /** The masked property the pattern is refused for, when it is: it cannot be run as it stands. */
  readonly refusedFor?: string | undefined;
  /** A stored value of the pattern was not given to the person, so there are no words for it. */
  readonly valueHidden?: boolean;
  readonly preview: PreviewState;
  readonly retryPreview: () => void;
  readonly typeName: string;
  readonly entityType: string;
  readonly candidates: readonly GraphNode[];
  readonly chosen: GraphNode | undefined;
  readonly onChoose: (node: GraphNode) => void;
  readonly showIds: boolean;
  /** What the run left to say above the pattern: the cancelled line, or the sentence of a refusal. */
  readonly notice: ReactNode;
  /** Save pattern…, given by the flow. */
  readonly saveLinks: ReactNode;
  readonly roleLine?: string | undefined;
  readonly onEdit: () => void;
  readonly editOff?: boolean | undefined;
  /** What the button back to the builder says, when it is not Edit. */
  readonly editLabel?: string | undefined;
  readonly onRun: () => void;
}

const REASON_ID = 'run-start-reason';

/** The pattern in plain words as the server wrote them, its bounds, the choice of where it starts, and the footer with Edit and Run pattern. The client writes the headings and the numbers of the bounds read from the answer; the phrases are the server's. */
export function PreviewScreen({ client, sourceId, sourceName, mask, maskLocked, refusedFor, valueHidden = false, preview, retryPreview, typeName, entityType, candidates, chosen, onChoose, showIds, notice, saveLinks, roleLine, editOff, onEdit, editLabel, onRun }: Props) {
  const ready = preview.kind === 'ready';
  // the reason the run is off is given when the preview's own words for it are
  const quiet = useQuiet(preview.kind === 'checking');
  const masked = preview.kind === 'invalid' ? maskedPropertiesOf(preview.problems) : undefined;
  const refusal = masked?.[0] ?? refusedFor;
  const blocked = (!ready && !valueHidden) || chosen === undefined || refusal !== undefined;
  return (
    <>
      <div className="run-body">
        {notice}
        {valueHidden ? <p className="search-panel-note">{RUN_COPY.hiddenValue}</p> : <PreviewText state={preview} sourceName={sourceName} retry={retryPreview} locked={maskLocked} />}
        <StartChoice client={client} sourceId={sourceId} sourceName={sourceName} mask={mask} typeName={typeName} entityType={entityType} candidates={candidates} chosen={chosen} onChoose={onChoose} showIds={showIds} inputId="run-start" />
        {saveLinks}
        {roleLine === undefined ? null : (
          <p id={roleLine} className="search-panel-note">
            {SAVED_COPY.viewerOnly}
          </p>
        )}
      </div>
      <div className="run-footer">
        <button type="button" className="secondary" disabled={editOff} aria-describedby={editOff === true ? roleLine : undefined} onClick={onEdit}>
          <span aria-hidden="true">‹ </span>
          {editLabel ?? RUN_COPY.edit}
        </button>
        <button type="button" className="primary" disabled={blocked} aria-describedby={blocked && !quiet ? REASON_ID : undefined} onClick={onRun}>
          {RUN_COPY.run}
        </button>
        {blocked && !quiet ? (
          <span id={REASON_ID} className="visually-hidden">
            {refusal !== undefined ? maskedRemedy(refusal, maskLocked) : ready || valueHidden ? RUN_COPY.pickOne : preview.kind === 'loading' || preview.kind === 'checking' || preview.kind === 'none' ? RUN_COPY.loadingPreview : RUN_COPY.previewFailed}
          </span>
        ) : null}
      </div>
    </>
  );
}

function PreviewText({ state, sourceName, retry, locked }: { readonly state: PreviewState; readonly sourceName: string; readonly retry: () => void; readonly locked: boolean }) {
  if (state.kind === 'none') return null;
  if (state.kind === 'covered') return <HeldUnavailable onRetry={retry} />;
  if (state.kind === 'loading' || state.kind === 'checking') {
    const loading = (
      <p className="search-panel-note" role="status">
        {RUN_COPY.loadingPreview}
      </p>
    );
    return state.kind === 'loading' ? loading : <AfterQuiet>{loading}</AfterQuiet>;
  }
  const masked = state.kind === 'invalid' ? maskedPropertiesOf(state.problems) : undefined;
  if (masked !== undefined) {
    return (
      <div className="patterns-state patterns-masked" role="alert">
        {masked.map((property) => (
          <p key={property}>{maskedRemedy(property, locked)}</p>
        ))}
      </div>
    );
  }
  if (state.kind === 'failed' || state.kind === 'invalid') {
    return (
      <div className="patterns-state" role="alert">
        <p>{RUN_COPY.previewFailed}</p>
        {state.kind === 'failed' ? <p>{failureView(state.failure, sourceName).text}</p> : state.problems.map((problem, index) => <p key={`${problem.code}-${index}`}>{problemText(problem, locked)}</p>)}
        <button type="button" className="secondary" onClick={retry}>
          {RUN_COPY.tryAgain}
        </button>
      </div>
    );
  }
  return <Words preview={state.preview} />;
}

function Words({ preview }: { readonly preview: PatternPreview }) {
  return (
    <>
      <p className="run-ok" role="status">
        <span aria-hidden="true">✓ </span>
        {RUN_COPY.mappingOk}
      </p>
      <section aria-label={RUN_COPY.inPlainWords}>
        <h3 className="supernode-label">{RUN_COPY.inPlainWords}</h3>
        <div className="run-words">
          <p>{preview.start.text}</p>
          {preview.steps.map((step, index) => (
            <div key={index}>
              <p>{accentPhrases(step.text, [step.fan?.text ?? '', step.timeOrder?.text ?? '', step.closesAtAnchor?.text ?? ''])}</p>
              {step.conditions.map((condition, row) => (
                <p key={row} className="run-words-sub">
                  {condition.text}
                </p>
              ))}
              {step.window === undefined ? null : <p className="run-words-sub">{step.window.text}</p>}
            </div>
          ))}
        </div>
      </section>
      <p className="run-bounds">
        {boundsLine(preview.bounds.pageLimit.value, preview.bounds.countCap.value)}
      </p>
    </>
  );
}
