import type { AdminAiDataResponse, AiDataFacts, AiStatusResponse, ThreadRetention } from '@neburyx/contracts';
import type { AiEnablement } from '../profile/ai-enablement.js';
import { settingStates } from './state.js';

interface AiDataInput {
  readonly facts: AiDataFacts | undefined;
  readonly enablement: AiEnablement;
  readonly configured: AiStatusResponse;
  /** What a close does with the assistant's chats; `undefined` while that cannot be read. */
  readonly threadRetention?: ThreadRetention | undefined;
}

/** Why each feature stands as it does is the answer of the settings read, without the console's own switch: that switch changes nothing of where data goes. */
export function aiDataPolicyOf({ facts, enablement, configured, threadRetention }: AiDataInput): AdminAiDataResponse['policy'] {
  if (facts === undefined) return null;
  const features = settingStates({ enablement, configured, saved: {} }).map(({ key, reason }) => {
    const feature = key === 'features.ask' ? 'ask' : key === 'features.summary' ? 'summary' : 'assistant';
    const state = reason === 'console' || reason === null ? 'configured' : reason;
    return { feature, state, model: state === 'deployment' || state === 'no-provider' ? null : (facts.models[feature] ?? null) } as const;
  });
  const configuredFeatures: ReadonlySet<string> = new Set(features.flatMap((item) => (item.state === 'configured' ? [item.feature] : [])));
  const examples = facts.examples.filter((example) => configuredFeatures.has(example.feature));
  return { provider: enablement.providerConfigured ? facts.provider : null, features, tracing: facts.tracing ?? null, assistantContext: facts.assistantContext ?? null, keptDays: { summary: facts.keptDays?.summary ?? null, assistant: facts.keptDays?.assistant ?? null }, ...(threadRetention === undefined ? {} : { threadRetention }), examples };
}
