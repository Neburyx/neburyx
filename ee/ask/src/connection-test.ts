import type { AiConnectionProbe, AiFeature } from '@neburyx/contracts';
import { createTextModel, productProviderOf, type ProviderConfiguration } from '@neburyx/ee-ai-runtime';

type TextModelOptions = Parameters<typeof createTextModel>[0];

interface ProbeInput extends Pick<TextModelOptions, 'env' | 'baseUrl' | 'onFailure'> {
  readonly configurations: readonly (readonly [AiFeature, ProviderConfiguration])[];
}

/** The whole of what is sent: no instructions, and nothing read from anywhere. */
const REQUEST = { promptId: 'connection-test', version: 1, values: 'Reply OK' };

/** One probe for each distinct model. Features that share a model share its call, under the longest deadline and the smallest output limit among them; nothing is retried. */
export function connectionProbes({ configurations, env, baseUrl, onFailure }: ProbeInput): AiConnectionProbe[] {
  const models = new Map<string, { readonly features: AiFeature[]; configuration: ProviderConfiguration }>();
  for (const [feature, configuration] of configurations) {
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
    async send(signal) {
      const model = productProviderOf(createTextModel({ configuration, env, ...(baseUrl === undefined ? {} : { baseUrl }), ...(onFailure === undefined ? {} : { onFailure }) }));
      const { status, usage } = await model.complete(REQUEST, signal);
      return { outcome: status === 'ok' ? 'ok' : 'failed', tokensIn: usage?.kind === 'known' ? usage.inputTokens : 'unknown', tokensOut: usage?.kind === 'known' ? usage.outputTokens : 'unknown' };
    },
  }));
}
