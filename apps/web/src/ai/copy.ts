import type { AiActionName } from './ai-actions.js';

export const AI_LABELS: Readonly<Record<AiActionName, string>> = { ask: 'Ask', assistant: 'Assistant', summarize: 'Summarize', notes: 'AI notes' };

export const UNAVAILABLE_REASON = 'Not available: AI is switched off, or no AI provider is configured.';

/** Why the AI controls are locked for a person whose role may not use AI features. */
export const ROLE_REASON = 'AI features are not available to your role.';

export const notAvailableText = (action: AiActionName): string => `${AI_LABELS[action]} is not available in this release yet.`;
