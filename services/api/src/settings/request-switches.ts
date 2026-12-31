import type { AiFeature, AuditEvent, AuditSink, CaseSummarizer } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import type { RequestRelease } from '../identity/release-check.js';
import type { SwitchLook, SwitchedOff } from './switches.js';

/** The switches as one request of an AI route meets them: looked at when it arrives, and again before anything it would read, send, keep or answer. */
export interface RequestSwitches {
  /** Why the feature of the route is off now, from the look when the request arrived. */
  readonly entry: SwitchedOff | undefined;
  /** The summarizer as the request may use it: one that cannot be called where the summary was off when the request arrived, and otherwise one that holds the request to the summary's switch from its first call. */
  summarizer(base: CaseSummarizer): CaseSummarizer;
  readonly summaryOff: boolean;
  /** Holds the request to the summary's switch too: it brought a drafted summary with it. */
  takesSummary(): void;
  /** The look at the person with the look at the switches behind it, so that every place that refuses a changed person refuses a feature that was switched off too. */
  release(person: RequestRelease): RequestRelease;
  /** Refuses the request, once recorded, where a feature it uses is off now. */
  stillOn(): Promise<void>;
  /** The refusal the request has had from a switch, if it has had one. */
  refusal(): AppError | undefined;
}

interface Who {
  readonly actorId: string;
  readonly actorRole: AuditEvent['actorRole'];
  readonly traceId: string;
}

export async function createRequestSwitches(look: SwitchLook, feature: AiFeature, audit: AuditSink, who: Who): Promise<RequestSwitches> {
  const entry = await look([feature]);
  // only the assistant reaches another feature of its own accord: it can draft a summary and take one that was drafted
  const summaryOff = entry === undefined && feature === 'assistant' && (await look(['summary'])) !== undefined;
  let usesSummary = false;
  let refusal: AppError | undefined;

  const stillOn = async (): Promise<void> => {
    if (refusal === undefined) {
      const reason = await look(usesSummary ? [feature, 'summary'] : [feature]);
      if (reason === undefined) return;
      refusal = new AppError('ACCESS_DENIED', { reason: 'ai-off' });
      // the refusal does not depend on its event, which the application queues and counts where it fails
      await audit.record({ ...who, action: 'ai.route_refused', result: 'refused', detail: { reason } }).catch(() => undefined);
    }
    throw refusal;
  };

  return {
    entry,
    summaryOff,
    takesSummary: () => {
      usesSummary ||= !summaryOff;
    },
    summarizer: (base) =>
      summaryOff
        ? { ...base, availability: () => ({ available: false, reason: 'switched-off' }), summarize: () => Promise.reject(new AppError('ACCESS_DENIED', { reason: 'ai-off' })) }
        : {
            ...base,
            summarize: (input, signal) => {
              usesSummary = true;
              return base.summarize(input, signal);
            },
          },
    release: (person) => ({
      ...person,
      // the switches are looked at wherever the person would be, so those places exist even where there is no one to read again
      applies: () => true,
      async confirm(withheld) {
        await person.confirm(withheld);
        await stillOn();
      },
      async confirmForRelease(withheld) {
        await stillOn();
        await person.confirmForRelease(withheld);
      },
      refused: () => refusal !== undefined || person.refused(),
    }),
    stillOn,
    refusal: () => refusal,
  };
}
