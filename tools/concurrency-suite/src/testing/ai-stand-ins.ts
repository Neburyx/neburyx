import type { CaseSummarizer } from '@neburyx/contracts';
import { createEnterpriseExtension, createInlineCheckRunner, createMemoryAssistantRunStore, createMemoryAssistantPendingStore, createMemoryAssistantThreadStore } from '@neburyx/ee-ask';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { makeAskFolder } from '../../../../services/api/src/testing/ask-folder.js';
import type { RigOptions } from '../rig.js';

const SUMMARIZER: CaseSummarizer = {
  maxElements: 300,
  availability: () => ({ available: true }),
  summarize: async () => ({ status: 'ok', sentences: [], citations: [], coverage: { retrieval: '0 shown', summary: 'none' }, removedCount: 0, sent: '', model: 'm', calls: 1, summaryToken: 'v1.x' }),
};

const INTENTS = { nodeById: { parameters: ['id'], template: 'entity', settings: { ref: { entityType: 'node_a', stableId: '$id' } } } };

/** The real enterprise extension, configured as an operator would, with a stub summarizer and a stub classifier in place of the model: the reads of an Ask question and of a summary click are the real ones. */
export async function aiLoadOptions(): Promise<RigOptions> {
  const extension = createEnterpriseExtension({ checks: createInlineCheckRunner() });
  const configured = await extension.configure?.({ preview: true }, { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS) }, { sourceIds: ['demo'] });
  if (configured?.ok !== true) throw new Error('the extension of the AI load could not be configured');
  return { extension, caseSummarizer: SUMMARIZER, askClassifier: { availability: () => ({ available: true }), classify: async () => ({ ok: true, intent: 'nodeById', entities: { id: 'H-1' } }) } };
}

/** The same extension with the assistant on, its model a stand-in on the loopback address: a turn makes its two reads through the gate as AI reads, beside the Ask and summary reads. */
export async function assistantLoadOptions(model: { readonly baseUrl: string }, checks: 'inline' | 'packaged' = 'inline'): Promise<RigOptions> {
  const extension = createEnterpriseExtension({ ...(checks === 'inline' ? { checks: createInlineCheckRunner() } : {}), modelBaseUrl: model.baseUrl, assistantRunStore: () => createMemoryAssistantRunStore(), assistantThreadStore: () => createMemoryAssistantThreadStore(), assistantPendingStore: () => createMemoryAssistantPendingStore() });
  const configured = await extension.configure?.({ preview: true }, { NEBURYX_ASK_API_KEY: 'not-a-real-key', NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo'], INTENTS), NEBURYX_ASSISTANT_MAX_STEPS: '4' }, { sourceIds: ['demo'], features: { ask: true, summary: true, assistant: true } });
  if (configured?.ok !== true) throw new Error('the extension of the assistant load could not be configured');
  extension.attachDurableAudit?.(checkedAuditSink({ record: () => Promise.resolve() }));
  return { extension, caseSummarizer: SUMMARIZER, askClassifier: { availability: () => ({ available: true }), classify: async () => ({ ok: true, intent: 'nodeById', entities: { id: 'H-1' } }) } };
}
