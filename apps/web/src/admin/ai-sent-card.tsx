import type { AdminAiDataResponse, AiDataFeature } from '@neburyx/contracts';
import { SETTING_NAMES } from './setting-names.js';

const EVERY_FEATURE = [
  'Sensitive property values are sent masked, which can leave part of a value, unless the person is shown them in clear.',
  'An identifier the mapping marks as personal is sent as a token in place of the ID; the same value in a title or property follows the masking rule.',
  'Text a person types is sent as typed.',
];

const MASKING = [
  'A mask can leave part of a value: the first letter of each word of a name, the first letter of an email address, or the country code and last two digits of a phone number. Otherwise a masked value shows as six bullets.',
];

const NEXT_CALL = 'A reply that cannot be used can lead to another call with the same content and a fixed note.';
const KEPT = 'The application database does keep the instructions, the content sent and the reply of each call, for';
const RECORDED = 'Each model call is recorded in the audit log with the model, the name, version and hash of the instructions, the token counts and the result';

// a summary token does not open while the summary is off, so nothing can be attached
const ATTACHED = 'An answer made with an attached summary also sends the titles and properties of the elements, the mapping’s descriptions of their types, the typology and the sentences of the summary, with the elements the summary cites that are not in view.';

/** The sentences that name a drafted summary, which the assistant can draft only while the case summary is on. */
const DRAFTED: Readonly<Record<string, string>> = {
  'Tool steps also send the names and descriptions of the reads and what they return, including element titles and properties, the mapping’s type descriptions, stored AI notes and a drafted summary. Where a typology is set, it is in the instructions of every tool step, and can also be read.':
    'Tool steps also send the names and descriptions of the reads and what they return, including element titles and properties, the mapping’s type descriptions and stored AI notes. Where a typology is set, it is in the instructions of every tool step, and can also be read.',
  'For the routing call, an answer from the view, an overview and a drafted summary, a reply that cannot be used can lead to another call with the same content and a fixed note.':
    'For the routing call, an answer from the view and an overview, a reply that cannot be used can lead to another call with the same content and a fixed note.',
};

const SENT: Record<AiDataFeature['feature'], { readonly sent: readonly string[]; readonly recorded: string }> = {
  ask: {
    sent: [
      'The question as typed, the operator’s classification instructions, and the names and structure of the person’s saved patterns, including counts and time gaps set in their steps, without their condition values.',
      'Nothing read from the graph.',
      'Where the instructions name something hidden from the person, a list of the questions they may ask is sent in their place.',
      'A call that the provider could not be reached for, or could not serve, can be sent again unchanged.',
    ],
    recorded: `${RECORDED}. Neither the text sent nor the reply is in the audit log.`,
  },
  summary: {
    sent: [
      'The elements of the view: their types, titles, IDs and properties. For relationships also their ends, times, how the source holds them, member counts and the rule that derived them. Also how many elements could not be read.',
      'The summary instructions and, where one is set, a typology.',
      'Where the operator’s instructions name something hidden from the person, the ones shipped with the product are sent instead, and a typology that does is left out.',
      NEXT_CALL,
    ],
    recorded: `${RECORDED}, and the ID of its run. Neither the text sent nor the reply is in the audit log. ${KEPT} the days NEBURYX_SUMMARY_RUN_RETENTION_DAYS sets.`,
  },
  assistant: {
    sent: [
      'Every message: the message as typed; the keys, types, IDs and relationships of the elements in view, which of them are selected and which one the investigation was opened on; a short record of earlier turns, with the titles of their elements; the names and structure of the person’s saved patterns, including counts and time gaps set in their steps; and the operator’s classification instructions, or a list of the questions the person may ask where those name something hidden from them.',
      ATTACHED,
      'An overview, drawn beside the refusal of a request for a verdict, sends a request the product writes in place of the message, with the titles, IDs, properties and relationships of the elements in view.',
      'Tool steps also send the names and descriptions of the reads and what they return, including element titles and properties, the mapping’s type descriptions, stored AI notes and a drafted summary. Where a typology is set, it is in the instructions of every tool step, and can also be read.',
      'Tool steps are given the earlier questions and answers of the thread only while that is set to be sent, below.',
      'Where the operator’s other instructions name something hidden from the person, the shipped ones are sent instead, and a typology or type description that does is left out.',
      'For the routing call, an answer from the view, an overview and a drafted summary, a reply that cannot be used can lead to another call with the same content and a fixed note.',
      'Each further tool step sends the conversation so far again, with the model’s own replies and what the reads returned; some of it may be left out to keep within the input limit. An answer that is not accepted also gets back what was removed from it and why.',
    ],
    recorded: `${RECORDED}, and the ID of its run. Neither the text sent nor the reply is in the audit log. ${KEPT} the days NEBURYX_ASSISTANT_RUN_RETENTION_DAYS sets. Each person’s thread also keeps their questions and the answers until it is cleared, by them or when the investigation is closed, archived or deleted. Clearing it themselves also blanks the content sent and the replies of its calls; their instructions stay until that retention time. A summary the assistant drafted is not blanked and stays for the days NEBURYX_SUMMARY_RUN_RETENTION_DAYS sets.`,
  },
};

/** The one sentence shown of each feature; the full list is under its Details. */
const BRIEF: Readonly<Record<AiDataFeature['feature'], string>> = {
  ask: 'The question as typed, the operator’s classification instructions, and the names and structure of the person’s saved patterns. Nothing read from the graph. See Details.',
  summary: 'The types, titles, IDs and properties of the elements in view and their relationships, and more: see Details.',
  assistant: 'The message, the elements in view, a record of earlier turns, and what its reads return, including titles and properties, and more: see Details.',
};

const lasting = (days: number | null): string => (days === null ? '' : ` for ${String(days)} ${days === 1 ? 'day' : 'days'}`);

/** A summary the assistant drafts is recorded as a case summary call, under the summary's days. */
function keptPhrase(feature: AiDataFeature['feature'], kept: NonNullable<AdminAiDataResponse['policy']>['keptDays'], drafts: boolean): string | undefined {
  if (feature === 'ask') return undefined;
  const calls = `The text sent and the replies, with any case data in them, are kept in the application database${lasting(kept[feature])}.`;
  if (feature === 'summary') return calls;
  const drafted = drafts ? ` Summaries it drafts are kept as case summary calls${lasting(kept.summary)}.` : '';
  return `${calls}${drafted} Each thread keeps its questions and answers until it is cleared or the investigation is closed, archived or deleted.`;
}

export function SentCard({ policy, turnedOff }: { readonly policy: NonNullable<AdminAiDataResponse['policy']>; readonly turnedOff: ReadonlySet<AiDataFeature['feature']> }) {
  const features = policy.features.filter((item) => item.state === 'configured');
  const context = policy.assistantContext;
  const drafts = features.some((item) => item.feature === 'summary') && !turnedOff.has('summary');
  return (
    <section className="ai-privacy-card ai-privacy-sent" aria-labelledby="ai-sent-title">
      <h2 id="ai-sent-title">Data sent to the model</h2>
      {features.length === 0 ? (
        <p>Nothing is sent to a model while no AI feature is set up.</p>
      ) : (
        <>
          <ul className="ai-privacy-rules">
            {EVERY_FEATURE.map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
          <details className="ai-privacy-more">
            <summary>How values are masked</summary>
            {MASKING.map((sentence) => (
              <p key={sentence}>{sentence}</p>
            ))}
          </details>
          {features.map(({ feature }) => {
            const name = SETTING_NAMES[`features.${feature}`];
            const kept = keptPhrase(feature, policy.keptDays, drafts);
            return (
              <section key={feature} className="ai-privacy-row" aria-labelledby={`ai-sent-${feature}`}>
                <h3 id={`ai-sent-${feature}`}>{name}</h3>
                {turnedOff.has(feature) ? <p>Turned off here: nothing is sent while it is off. When on, it sends:</p> : null}
                <p>{BRIEF[feature]}</p>
                {kept === undefined ? null : <p className="ai-privacy-state">{kept}</p>}
                {feature === 'assistant' && context !== null ? (
                  <>
                    <dl className="ai-privacy-locked">
                      <div>
                        <dt>Earlier questions and answers</dt>
                        <dd>{context.text ? 'Sent to the tool steps' : 'Not sent'}</dd>
                      </div>
                      <div>
                        <dt>Earlier turns used</dt>
                        <dd>{context.turns}</dd>
                      </div>
                    </dl>
                    <p className="ai-privacy-state">Set in the deployment settings; the console cannot change them.</p>
                  </>
                ) : null}
                <details className="ai-privacy-more">
                  <summary aria-label={`Details of ${name}`}>Details</summary>
                  <ul>
                    {SENT[feature].sent
                      .filter((sentence) => drafts || sentence !== ATTACHED)
                      .map((sentence) => (drafts ? sentence : (DRAFTED[sentence] ?? sentence)))
                      .map((sentence) => (
                        <li key={sentence}>{sentence}</li>
                      ))}
                  </ul>
                  <p>{SENT[feature].recorded}</p>
                  {feature === 'assistant' && context !== null ? <p>The two settings above are NEBURYX_ASSISTANT_CONTEXT_TEXT and NEBURYX_ASSISTANT_CONTEXT_TURNS.</p> : null}
                </details>
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
