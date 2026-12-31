import type { AdminAiDataResponse, AiDataFeature } from '@neburyx/contracts';
import { SETTING_NAMES } from './setting-names.js';

const EVERY_FEATURE = [
  'Sensitive property values are sent masked unless the person is shown them in clear.',
  'An identifier the mapping marks as personal is sent as a token in place of the ID. The same value in a title or property follows the masking rule.',
  'Text a person types is sent as typed.',
];

const NEXT_CALL = 'A reply that cannot be used can lead to another call with the same content and a fixed note.';
const RECORDED = 'Each model call is recorded in the audit log with the model, the name, version and hash of the instructions, the token counts and the result';

const SENT: Record<AiDataFeature['feature'], { readonly sent: readonly string[]; readonly recorded: string }> = {
  ask: {
    sent: [
      'The question as typed, the operator’s classification instructions, and the names and structure of the person’s saved patterns, without their condition values.',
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
    recorded: `${RECORDED}, and the ID of its run. Neither the text sent nor the reply is in the audit log.`,
  },
  assistant: {
    sent: [
      'Every message: the message as typed; the keys, types, IDs and relationships of the elements in view; a short record of earlier turns, with the titles of their elements; the names and structure of the person’s saved patterns; and the operator’s classification instructions, or a list of the questions the person may ask where those name something hidden from them.',
      'An answer made with an attached summary also sends the titles and properties of the elements, what is selected, the mapping’s descriptions of their types, the typology and the sentences of the summary. An overview sends a request the product writes in place of the message.',
      'Tool steps also send the names and descriptions of the reads and what they return, including element titles and properties, the mapping’s type descriptions, stored AI notes, the typology and a drafted summary.',
      'Tool steps are given the earlier questions and answers of the thread only while that is set to be sent, below.',
      'Where the operator’s other instructions name something hidden from the person, the shipped ones are sent instead, and a typology or type description that does is left out.',
      NEXT_CALL,
    ],
    recorded: `${RECORDED}, and the ID of its run. Neither the text sent nor the reply is in the audit log.`,
  },
};

export function SentCard({ policy }: { readonly policy: NonNullable<AdminAiDataResponse['policy']> }) {
  const features = policy.features.filter((item) => item.state === 'configured');
  const context = policy.assistantContext;
  return (
    <section className="ai-privacy-card ai-privacy-sent" aria-labelledby="ai-sent-title">
      <h2 id="ai-sent-title">Data sent to the model</h2>
      {features.length === 0 ? (
        <p>Nothing is sent to a model while no AI feature is set up.</p>
      ) : (
        <>
          {EVERY_FEATURE.map((sentence) => (
            <p key={sentence}>{sentence}</p>
          ))}
          {features.map(({ feature }) => (
            <section key={feature} aria-labelledby={`ai-sent-${feature}`}>
              <h3 id={`ai-sent-${feature}`}>{SETTING_NAMES[`features.${feature}`]}</h3>
              <ul>
                {SENT[feature].sent.map((sentence) => (
                  <li key={sentence}>{sentence}</li>
                ))}
              </ul>
              {feature === 'assistant' && context !== null ? (
                <>
                  <dl className="ai-privacy-facts">
                    <div>
                      <dt>Earlier questions and answers</dt>
                      <dd>{context.text ? 'Sent to the tool steps' : 'Not sent'}</dd>
                    </div>
                    <div>
                      <dt>Earlier turns used</dt>
                      <dd>{context.turns}</dd>
                    </div>
                  </dl>
                  <p className="ai-privacy-state">Set in the deployment settings (NEBURYX_ASSISTANT_CONTEXT_TEXT and NEBURYX_ASSISTANT_CONTEXT_TURNS). The console cannot change them.</p>
                </>
              ) : null}
              <p className="ai-privacy-state">{SENT[feature].recorded}</p>
            </section>
          ))}
        </>
      )}
    </section>
  );
}
