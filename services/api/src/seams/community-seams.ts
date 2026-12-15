import { withBreaker } from './breaker.js';
import { createReadSlots } from './read-slots.js';
import { communityDecision, EvidenceUnavailableError, type EvidencePackStore } from '@neburyx/contracts';
import type { AskClassifier, AuditSink, CaseSummarizer, PolicyProvider, Seams } from './seams.js';

export const communityPolicy: PolicyProvider = {
  authorizeSource: () => Promise.resolve({ allowed: true }),
  decidePerson: () => Promise.resolve(communityDecision()),
};

export const communityAudit: AuditSink = {
  record: () => Promise.resolve(),
};

export const communityAskClassifier: AskClassifier = {
  availability: () => ({ available: false, reason: 'not_in_this_edition' }),
  classify: () => Promise.resolve({ ok: false, cause: 'unavailable' }),
};

export const communityCaseSummarizer: CaseSummarizer = {
  maxElements: 0,
  availability: () => ({ available: false, reason: 'not_in_this_edition' }),
  summarize: () => Promise.reject(new Error('the case summary is not available in this edition')),
};

const notInThisEdition = (): Promise<never> => Promise.reject(new EvidenceUnavailableError('not-in-this-edition'));

export const communityEvidencePacks: EvidencePackStore = {
  availability: () => ({ available: false, reason: 'not-in-this-edition' }),
  append: notInThisEdition,
  read: notInThisEdition,
  readRecord: notInThisEdition,
  list: notInThisEdition,
  recordFinding: notInThisEdition,
  findings: notInThisEdition,
};

/** The Community seams; each call has read slots of its own, so one process builds them once. `aiShare` is the share of each pool of slots that AI reads may hold. */
export function communitySeams(options: { readonly aiShare?: number } = {}): Seams {
  return {
    policy: communityPolicy,
    audit: communityAudit,
    readAudit: communityAudit,
    coordinator: withBreaker(createReadSlots(options.aiShare === undefined ? {} : { aiShare: options.aiShare })),
    askClassifier: communityAskClassifier,
    caseSummarizer: communityCaseSummarizer,
    evidencePacks: communityEvidencePacks,
  };
}
