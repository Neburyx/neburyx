import type { AssistantThreadResponse } from '@neburyx/contracts';
import { useState } from 'react';
import { ScreeningNotes } from './screening-notes.js';
import { ASSISTANT_COPY, causeText, earlierText, sourcesText } from './copy.js';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { storedViewOf, valueFromReads, type ValueOf } from './stored-answer.js';
import type { RefReads } from './stored-reads.js';
import type { ViewAnswer } from './assistant-session.js';
import { StoredAskCard } from './stored-ask-card.js';
import { StoredSources } from './stored-sources.js';
import { ViewAnswerCard, type SourcesControl } from './view-answer-card.js';

type Turn = AssistantThreadResponse['turns'][number];

const routeTag = (route: Turn['route']): string => (route === 'ask' ? ASSISTANT_COPY.routeAsk : route === 'view' ? ASSISTANT_COPY.routeView : ASSISTANT_COPY.routeRefuse);

const rowLabelOf = (turn: Turn): string => `${routeTag(turn.route)}, ${turn.outcome === 'answered' ? ASSISTANT_COPY.storedAnswered : ASSISTANT_COPY.storedRefused}`;

function RowParts({ turn }: { readonly turn: Turn }) {
  return (
    <>
      <span className="assistant-tag">{routeTag(turn.route)}</span>
      <span className="assistant-stored-what">{turn.intent ?? (turn.cause === undefined ? '' : causeText(turn.cause))}</span>
      <span className="assistant-stored-end">{turn.outcome === 'answered' ? ASSISTANT_COPY.storedAnswered : turn.outcome === 'waiting' ? ASSISTANT_COPY.waitingClosed : ASSISTANT_COPY.storedRefused}</span>
      {turn.citedElements === undefined ? null : <span className="assistant-stored-count">{sourcesText(turn.citedElements)}</span>}
    </>
  );
}

/** A turn that ran screening and kept no sentence of the model: the server says so on the stored answer, before any masking, and the turn is drawn as the screening notes alone, as it was live. An answer stored without the field is drawn as it was stored. */
const notAnsweredAlone = (answer: NonNullable<Turn['answer']>): boolean => answer.screeningOnly === true && (answer.screenings?.length ?? 0) > 0;

function StoredAnswer({ answer, valueFor, intent, reads }: { readonly answer: NonNullable<Turn['answer']>; readonly valueFor: ValueOf; readonly intent: string | undefined; readonly reads: RefReads }) {
  const view = storedViewOf(answer, valueFor, useProfileWhenProvided());
  // an answer stored before the model and the coverage were kept has neither, and the card draws neither
  const shown = { status: 'answered', route: 'view', blocks: view.blocks, citations: [], coverage: answer.coverage ?? { retrieval: '', summary: '' }, model: answer.model ?? '', calls: 0 } as unknown as ViewAnswer;
  const sourcesControl = (control: SourcesControl) => <StoredSources entries={view.entries} refs={view.refs} open={control.open} onOpenChange={control.setOpen} focusRequest={control.focusRequest} onFocusHandled={control.onFocusHandled} />;
  // the list of sources stands under the overview of a refusal when there is one, else under the blocks
  const overviewAt = view.refusals.findIndex((refusal) => refusal.overview !== undefined);
  return (
    <>
      {view.askResults.map((result, index) => (
        <StoredAskCard key={index} result={result} intent={intent} reads={reads} />
      ))}
      {view.refusals.map((refusal, index) => (
        <div key={index} className="assistant-stored-refusal">
          <p className="assistant-refusal-sentence">{refusal.sentence}</p>
          {refusal.overview === undefined ? null : <ViewAnswerCard answer={{ ...shown, blocks: refusal.overview }} entries={view.entries} heading={ASSISTANT_COPY.overviewHeading} sources={false} stored {...(index === overviewAt ? { renderSources: sourcesControl } : {})} />}
        </div>
      ))}
      {view.blocks.length === 0 ? null : <ViewAnswerCard answer={shown} entries={view.entries} sources={false} stored {...(overviewAt === -1 ? { renderSources: sourcesControl } : {})} />}
    </>
  );
}

/** The line for an answer that could not be checked, with one press to check again where the server offers it. */
function Unchecked({ retry }: { readonly retry: (() => Promise<unknown>) | undefined }) {
  const [checking, setChecking] = useState(false);
  return (
    <div className="assistant-stored-hidden">
      <p>{ASSISTANT_COPY.storedUnchecked}</p>
      {retry === undefined ? null : (
        <button
          type="button"
          className="ask-continue"
          disabled={checking}
          onClick={(event) => {
            // the button is disabled and may go: the turn holds the focus through the check
            event.currentTarget.closest<HTMLElement>('[data-stored-turn]')?.focus();
            setChecking(true);
            void retry().finally(() => setChecking(false));
          }}
        >
          {ASSISTANT_COPY.tryAgain}
        </button>
      )}
    </div>
  );
}

/** The line a turn says in place of its answer. */
const lineOf = (turn: Turn): string | undefined => (turn.accessChanged === true ? ASSISTANT_COPY.storedAccessChanged : turn.unchecked === true ? ASSISTANT_COPY.storedUnchecked : undefined);

/** The line the thread ends on, which a notice under it does not say again. */
export const lastLineOf = (turns: AssistantThreadResponse['turns']): string | undefined => {
  const last = turns.at(-1);
  return last === undefined ? undefined : lineOf(last);
};

/** A withheld item right under one with the same line and with no question of its own adds nothing, so its line is not said again; a press to check again moves up to the line that stays. */
function saidOnce(turns: AssistantThreadResponse['turns']): AssistantThreadResponse['turns'] {
  const said: AssistantThreadResponse['turns'] = [];
  for (const turn of turns) {
    const above = said.at(-1);
    if (above !== undefined && turn.question === undefined && lineOf(turn) !== undefined && lineOf(turn) === lineOf(above)) {
      if (turn.retry === true) said[said.length - 1] = { ...above, retry: true };
    } else said.push(turn);
  }
  return said;
}

/** A turn with a question, an answer or a line saying why none is shown is drawn as a turn; any other as a row. */
const drawnAsTurn = (turn: Turn): boolean => turn.question !== undefined || turn.answer !== undefined || turn.accessChanged === true || turn.unchecked === true || turn.leftOut === true;

export function StoredTurns({ turns, earlier, retention, reads, drawsValues, checkAgain }: { readonly turns: AssistantThreadResponse['turns']; readonly retention: AssistantThreadResponse['retention']; readonly earlier: number; readonly reads: RefReads; /** Whether some answer shown holds a bound value, so that the reading of values has something to say. */ readonly drawsValues: boolean; readonly checkAgain: () => Promise<unknown> }) {
  const valueFor = valueFromReads(reads);
  return (
    <section className="assistant-stored" aria-labelledby="assistant-stored-heading">
      <h3 id="assistant-stored-heading" className="visually-hidden">
        {ASSISTANT_COPY.storedHeading}
      </h3>
      <p className="assistant-stored-notice">{ASSISTANT_COPY.storedNotice[retention ?? 'unknown']}</p>
      {drawsValues && reads.loading ? <p className="ask-note" role="status">{ASSISTANT_COPY.valuesLoading}</p> : null}
      {drawsValues && reads.failed ? (
        <p className="ask-note" role="alert">
          {ASSISTANT_COPY.valuesFailed}{' '}
          <button type="button" className="ask-continue" onClick={reads.retry}>
            {ASSISTANT_COPY.tryAgain}
          </button>
        </p>
      ) : null}
      {earlier > 0 ? <p className="ask-note">{earlierText(earlier)}</p> : null}
      <ol className="assistant-stored-list">
        {saidOnce(turns).map((turn) =>
          !drawnAsTurn(turn) ? (
            <li key={turn.seq} className="assistant-stored-row" aria-label={rowLabelOf(turn)}>
              <RowParts turn={turn} />
            </li>
          ) : (
            <li key={turn.seq} className="assistant-turn assistant-stored-turn" data-stored-turn={turn.seq} tabIndex={-1}>
              {turn.question === undefined ? null : (
                <p className="assistant-message">
                  <span className="visually-hidden">{ASSISTANT_COPY.you}: </span>
                  {turn.question}
                </p>
              )}
              {turn.accessChanged === true ? (
                <p className="assistant-stored-hidden">{ASSISTANT_COPY.storedAccessChanged}</p>
              ) : turn.unchecked === true ? (
                <Unchecked retry={turn.retry === true ? checkAgain : undefined} />
              ) : turn.answer === undefined && turn.leftOut !== true ? (
                <p className="assistant-stored-row" aria-label={rowLabelOf(turn)}>
                  <RowParts turn={turn} />
                </p>
              ) : (
                <>
                  {turn.answer === undefined || notAnsweredAlone(turn.answer) ? null : <StoredAnswer answer={turn.answer} valueFor={valueFor} intent={turn.intent} reads={reads} />}
                  <ScreeningNotes notes={turn.answer?.screenings} />
                  {turn.leftOut === true ? <p className="ask-note">{ASSISTANT_COPY.storedLeftOut}</p> : null}
                </>
              )}
            </li>
          ),
        )}
      </ol>
    </section>
  );
}
