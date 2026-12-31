import { adminAiDataResponseSchema, type AiDataFacts, type AiStatusResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { AiEnablement } from '../profile/ai-enablement.js';
import { aiDataPolicyOf } from './ai-data.js';

const facts: AiDataFacts = { provider: { name: 'anthropic', host: 'api.anthropic.com' }, models: { ask: 'model-a', summary: 'model-s', assistant: 'model-t' }, tracing: { state: 'off' }, examples: [] };
const enablement: AiEnablement = { providerConfigured: true, ask: true, summary: true, assistant: true };
const configured: AiStatusResponse = { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 100, model: 'model-t' }, agent: { available: false, reason: 'switched off' } };
const policyOf = (over: { readonly enablement?: AiEnablement; readonly configured?: AiStatusResponse; readonly facts?: AiDataFacts } = {}) => aiDataPolicyOf({ facts, enablement, configured, ...over });

describe('where the data of the AI features goes', () => {
  it('is the facts of the extension with the state of each feature', () => {
    const policy = policyOf();
    expect(adminAiDataResponseSchema.parse({ policy })).toEqual({
      policy: {
        provider: { name: 'anthropic', host: 'api.anthropic.com' },
        features: [
          { feature: 'ask', state: 'configured', model: 'model-a' },
          { feature: 'summary', state: 'configured', model: 'model-s' },
          { feature: 'assistant', state: 'configured', model: 'model-t' },
        ],
        tracing: { state: 'off' },
        assistantContext: null,
        keptDays: { summary: null, assistant: null },
        examples: [],
      },
    });
  });

  it('says why a feature stands as it does, and names no model whose settings are unread', () => {
    const policy = policyOf({ enablement: { ...enablement, ask: false }, configured: { ...configured, summary: { available: false } } });
    expect(policy?.features.slice(0, 2)).toEqual([
      { feature: 'ask', state: 'deployment', model: null },
      { feature: 'summary', state: 'not-configured', model: 'model-s' },
    ]);
  });

  it('names no provider and no model where no provider is configured', () => {
    const policy = policyOf({ enablement: { ...enablement, providerConfigured: false } });
    expect(policy?.provider).toBeNull();
    expect(policy?.features).toEqual(['ask', 'summary', 'assistant'].map((feature) => ({ feature, state: 'no-provider', model: null })));
  });

  it('passes on how much of a thread the assistant is given', () => {
    expect(policyOf({ facts: { ...facts, assistantContext: { text: false, turns: 4 } } })?.assistantContext).toEqual({ text: false, turns: 4 });
    expect(policyOf({ facts: { ...facts, keptDays: { summary: 7 } } })?.keptDays).toEqual({ summary: 7, assistant: null });
  });

  it('gives the examples of the configured features only', () => {
    const examples = (['ask', 'summary'] as const).map((feature) => ({ feature, title: feature, sections: [] }));
    const policy = policyOf({ facts: { ...facts, examples }, enablement: { ...enablement, ask: false } });
    expect(policy?.examples.map((example) => example.feature)).toEqual(['summary']);
  });

  it('gives no tracing state where the extension read none', () => {
    const { tracing: _tracing, ...untraced } = facts;
    expect(policyOf({ facts: untraced })?.tracing).toBeNull();
  });

  it('is null where no AI feature is part of the deployment', () => {
    expect(aiDataPolicyOf({ facts: undefined, enablement, configured })).toBeNull();
  });
});
