import { featureSwitches, createTextModel, type AiFeatureSwitches, type Env, type ProviderConfiguration, type TextModelOptions } from '@neburyx/ee-ai-runtime';
import type { TextModel } from '@neburyx-kit/llm-runtime';
import type { AskConfiguration } from './configure.js';
import { assistantProviderConfiguration } from './assistant/provider-configuration.js';
import type { AssistantSettings } from './assistant/settings.js';
import { summaryProviderConfiguration } from './case-summary/provider-configuration.js';
import type { SummarySettings } from './case-summary/settings.js';

export interface FeatureTextModelsInput {
  readonly features?: Partial<AiFeatureSwitches>;
  /** Ask's configuration, which exists only when Ask is on and its settings are valid. */
  readonly ask: AskConfiguration | undefined;
  /** The provider configuration the summary and the assistant share with Ask, which exists when either is on and the settings are valid. */
  readonly provider: ProviderConfiguration | undefined;
  readonly summary: SummarySettings | undefined;
  readonly assistant: AssistantSettings | undefined;
  readonly env: Env;
  /** Only a test sets this, to a stub on the loopback address. */
  readonly baseUrl?: string;
  readonly onFailure?: TextModelOptions['onFailure'];
}

/** A port exists only for a feature that is on and configured; a feature that is off exposes no model path at all. */
export interface FeatureTextModels {
  readonly ask?: TextModel;
  readonly summary?: TextModel;
  readonly assistant?: TextModel;
}

/**
 * The text model of each feature over its own model settings: Ask over its configuration; the summary and the assistant over the shared provider configuration with their own model, timeout and output limit and no
 * retry inside the client, whatever Ask is set to. Credential, effort and cache come from the shared configuration, and Ask's own configuration is not changed.
 */
export function createFeatureTextModels(input: FeatureTextModelsInput): FeatureTextModels {
  const switches = featureSwitches(input.features);
  const common = { env: input.env, ...(input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }) };
  return {
    ...(switches.ask && input.ask !== undefined ? { ask: createTextModel({ configuration: input.ask, ...common, ...(input.onFailure === undefined ? {} : { onFailure: input.onFailure }) }) } : {}),
    ...(switches.summary && input.provider !== undefined && input.summary !== undefined ? { summary: createTextModel({ configuration: summaryProviderConfiguration(input.provider, input.summary), ...common }) } : {}),
    ...(switches.assistant && input.provider !== undefined && input.assistant !== undefined ? { assistant: createTextModel({ configuration: assistantProviderConfiguration(input.provider, input.assistant), ...common }) } : {}),
  };
}
