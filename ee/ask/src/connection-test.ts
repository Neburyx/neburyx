import type { AiConnectionOutcome, AiConnectionProbe, AiConnectionReply, AiFeature } from '@neburyx/contracts';
import { createTextModel, productProviderOf, readProviderKey, type FailureCode, type ProviderConfiguration } from '@neburyx/ee-ai-runtime';

type TextModelOptions = Parameters<typeof createTextModel>[0];

interface ProbeInput extends Pick<TextModelOptions, 'env' | 'baseUrl' | 'onFailure'> {
  readonly configurations: readonly (readonly [AiFeature, ProviderConfiguration])[];
  /** Only a test sets this, to a key read that never ends. */
  readonly readKey?: typeof readProviderKey;
}

/** The whole of what is sent: no instructions, and nothing read from anywhere. */
const REQUEST = { promptId: 'connection-test', version: 1, values: 'Reply OK' };

const OUTCOMES: Readonly<Record<FailureCode, AiConnectionOutcome>> = {
  timeout: 'timed-out',
  unreachable: 'unreachable',
  rejected: 'rejected',
  'rate-limited': 'rate-limited',
  'provider-error': 'provider-error',
  'bad-reply': 'unusable-reply',
  truncated: 'unusable-reply',
};

const unanswered = (outcome: AiConnectionOutcome, sent: boolean): AiConnectionReply => ({ outcome, tokensIn: 'unknown', tokensOut: 'unknown', sent });

interface Ended {
  readonly reply: AiConnectionReply;
  /** Whether the deadline or the caller ended it, rather than the model or the key read. */
  readonly stopped: boolean;
}

/** One call of one model, the key read included, ended at the deadline whether or not either of them returns. */
async function call(input: ProbeInput, configuration: ProviderConfiguration, caller: AbortSignal): Promise<AiConnectionReply> {
  const { env, baseUrl, onFailure, readKey = readProviderKey } = input;
  if (caller.aborted) return unanswered('cancelled', false);
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), configuration.limits.timeoutMs);
  const signal = AbortSignal.any([caller, deadline.signal]);
  const listening = new AbortController();
  let sent = false;
  let status: number | undefined;
  const report: NonNullable<TextModelOptions['onFailure']> = (failure) => {
    status = failure.status;
    onFailure?.(failure);
  };
  const answer = async (): Promise<Ended> => {
    if ((await readKey(configuration, env)) === undefined) {
      report({ code: 'rejected' });
      return { reply: unanswered('rejected', false), stopped: false };
    }
    if (signal.aborted) return { reply: unanswered('timed-out', false), stopped: true };
    const model = productProviderOf(createTextModel({ configuration, env, onFailure: report, ...(baseUrl === undefined ? {} : { baseUrl }) }));
    sent = true;
    const answered = await model.complete(REQUEST, signal);
    const tokens = answered.usage?.kind === 'known' ? { tokensIn: answered.usage.inputTokens, tokensOut: answered.usage.outputTokens } : { tokensIn: 'unknown' as const, tokensOut: 'unknown' as const };
    if (answered.status !== 'failed') return { reply: { outcome: answered.status, ...tokens, sent }, stopped: false };
    const outcome = status === 404 ? 'model-not-found' : OUTCOMES[answered.code];
    return { reply: { outcome, ...tokens, sent }, stopped: answered.code === 'timeout' };
  };
  const stopped = new Promise<Ended>((resolve) => {
    signal.addEventListener('abort', () => resolve({ reply: unanswered('timed-out', sent), stopped: true }), { once: true, signal: listening.signal });
  });
  try {
    const ended = await Promise.race([answer(), stopped]);
    // a call the caller ended comes back as a timeout: it is told apart here, as it ends, so one that had finished keeps its own outcome
    return ended.stopped && caller.aborted ? { ...ended.reply, outcome: 'cancelled' } : ended.reply;
  } catch {
    return unanswered('provider-error', sent);
  } finally {
    clearTimeout(timer);
    listening.abort();
  }
}

/** One probe for each distinct model. Features that share a model share its call, under the longest deadline and the smallest output limit among them; nothing is retried. */
export function connectionProbes(input: ProbeInput): AiConnectionProbe[] {
  const models = new Map<string, { readonly features: AiFeature[]; configuration: ProviderConfiguration }>();
  for (const [feature, configuration] of input.configurations) {
    const held = models.get(configuration.model);
    const { timeoutMs, maxTokens } = configuration.limits;
    const limits = { ...configuration.limits, maxRetries: 0, timeoutMs: Math.max(timeoutMs, held?.configuration.limits.timeoutMs ?? timeoutMs), maxTokens: Math.min(maxTokens, held?.configuration.limits.maxTokens ?? maxTokens) };
    if (held === undefined) models.set(configuration.model, { features: [feature], configuration: { ...configuration, limits } });
    else {
      held.features.push(feature);
      held.configuration = { ...held.configuration, limits };
    }
  }
  return [...models].map(([modelRef, { features, configuration }]) => ({
    modelRef,
    features,
    send: (signal) => call(input, configuration, signal),
  }));
}
