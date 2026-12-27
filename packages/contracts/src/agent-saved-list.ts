import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { AGENT_CHECK_LIMITS, AGENT_CHECKED_LIST_MAX, agentCheckedListItemSchema, hasNotRunReason, shownSavedCheckedListSchema } from './agent-checked-list.js';
import { RUN_RANGES } from './agent-settings.js';
import { readViewKeys } from './view-keys.js';

/** The most distinct references one saved list holds: the most a run may record. */
export const SAVED_CHECKED_LIST_REFERENCES_MAX = RUN_RANGES.references.max;

/** The longest key of one reference: the product's stored-ID token of an element, never a value of it. */
export const SAVED_CHECKED_LIST_KEY_MAX = 4096;

/** The ended states whose run keeps its record, the only runs whose list is saved. */
export const SAVED_CHECKED_LIST_RUN_STATES = ['finished', 'found-nothing', 'limit-reached'] as const;

const versionText = z.string().min(1).max(256);
const runShortIdSchema = z.string().regex(/^[0-9a-f]{8}$/);

/** The run's short identifier: the first eight characters of its UUID. */
export const runShortIdOf = (runId: string): string => runId.slice(0, 8);

/**
 * What a list was saved under: the run's policy, mask, mapping and plan versions, the identity of the source the investigation was opened on, and the version of the pack's pattern list its positions number (absent on a list stored without one). Versions and a hash only.
 */
export const savedCheckedListBindingsSchema = z.strictObject({ policyVersion: versionText, mask: z.boolean(), mappingVersion: versionText, planVersion: versionText, sourceIdentity: versionText, patternListVersion: versionText.optional() });

/** One saved check: the check as the checked list shows it, and the positions of its references in the document's list. */
const savedCheckSchema = z.strictObject({ check: agentCheckedListItemSchema, refs: z.array(z.number().int().nonnegative()).max(SAVED_CHECKED_LIST_REFERENCES_MAX) });

/**
 * A saved checked list as it is stored: who saved it and when, the run it was built from, its bindings and its header facts, and each check with its ID, version, label, state, reason, labelled figures and the references the saver could read
 * at the save. Closed at every depth: no field holds a title, a name, a property value or free text, and a reference is only the element's key.
 */
export const savedCheckedListDocumentSchema = z
  .strictObject({
    listId: z.uuid(),
    savedBy: z.uuid(),
    savedAt: z.iso.datetime(),
    runId: z.uuid(),
    runShortId: runShortIdSchema,
    sourceId: z.string().min(1).max(256),
    bindings: savedCheckedListBindingsSchema,
    runState: z.enum(SAVED_CHECKED_LIST_RUN_STATES),
    resultKind: z.literal('partial').optional(),
    limit: z.enum(AGENT_CHECK_LIMITS).optional(),
    references: z.array(z.string().min(1).max(SAVED_CHECKED_LIST_KEY_MAX)).max(SAVED_CHECKED_LIST_REFERENCES_MAX),
    items: z.array(savedCheckSchema).max(AGENT_CHECKED_LIST_MAX),
  })
  .refine((document) => document.runShortId === runShortIdOf(document.runId), { message: 'the short identifier is the run\'s own' })
  .refine((document) => (document.resultKind === undefined) === (document.limit === undefined) && (document.resultKind === undefined || document.runState === 'limit-reached'), { message: 'a partial result names its limit, and only a run that reached one' })
  .refine((document) => document.items.every((item) => item.check.version.plan === document.bindings.planVersion), { message: 'every check is of the plan the list was saved under' })
  .refine((document) => document.items.every((item) => hasNotRunReason(item.check)), { message: 'a saved check that did not run keeps its reason' })
  .refine((document) => document.items.every((item) => new Set(item.refs).size === item.refs.length && item.refs.every((at) => at < document.references.length)), { message: 'a check names each of its references once, from the list' })
  .refine((document) => readViewKeys(document.references, document.sourceId).ok, { message: 'every reference is an element key of the list\'s source, once' });
export type SavedCheckedListDocument = z.infer<typeof savedCheckedListDocumentSchema>;

/** `POST /v1/investigations/{id}/checked-lists` and `GET /v1/investigations/{id}/checked-list`: the investigation by id. */
export const savedCheckedListParamsSchema = z.strictObject({ id: z.uuid() });

/** The save names the run and nothing else of the list, which the server builds itself; `mask: false` asks to save the list of a run that read without the mask. */
export const saveCheckedListRequestSchema = z.strictObject({ runId: z.uuid(), mask: z.boolean().optional() });

/** A saved list: its identifier, when it was saved and the run's short identifier. Nothing of the document. */
export const saveCheckedListResponseSchema = z.strictObject({ listId: z.uuid(), savedAt: z.iso.datetime(), runShortId: runShortIdSchema });
export type SaveCheckedListResponse = z.infer<typeof saveCheckedListResponseSchema>;

/** The masking of the reader's session; the saved list's own mask is never a binding on a display. */
export const savedCheckedListQuerySchema = z.strictObject({ mask: z.enum(['true', 'false']).optional() });

/**
 * The reader's saved list as they may see it now: when it was saved, the saver's display name as it is now and the run's short identifier, and the list built from the document with its figures recomputed or withheld for the reader. No
 * list identifier and no reference.
 */
export const savedCheckedListResponseSchema = z.strictObject({ ...answerTagFields, savedAt: z.iso.datetime(), saverName: z.string().min(1).optional(), runShortId: runShortIdSchema, list: shownSavedCheckedListSchema });
export type SavedCheckedListResponse = z.infer<typeof savedCheckedListResponseSchema>;
