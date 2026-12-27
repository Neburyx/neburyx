import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { referenceTextSchema, referenceValueSchema } from './entities.js';
import { FILTER_KINDS, MAX_FILTER_TEXT, MAX_FILTER_VALUES } from './expand.js';
import { accessTagSchema, draftBasisSchema, elementRefSchema, nodeSchema } from './graph.js';
import { momentKey } from './moment-key.js';
import { compareStyleValue, isDecimalText, isOrdered } from './value.js';

/** The longest case reference and title, in characters (the database checks the same limits). */
export const MAX_CASE_REF_LENGTH = 100;
export const MAX_TITLE_LENGTH = 200;

export const codePoints = (text: string): number => Array.from(text).length;
const text = z.string().min(1);

export const holdsNoNulOrLoneSurrogate = (value: string): boolean => !value.includes('\u0000') && !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(value);

/** The longest note of a draft or a named view, in characters (the database checks the same limit). */
export const MAX_NOTES_LENGTH = 10_000;

/** The note of the Save dialog that a draft carries; `null` when there is none. */
export const notesSchema = z
  .string()
  .refine(holdsNoNulOrLoneSurrogate, { message: 'a note has no NUL and no unpaired surrogate' })
  .refine((value) => codePoints(value) <= MAX_NOTES_LENGTH, { message: 'a note is at most 10,000 characters' })
  .meta({ maxLength: MAX_NOTES_LENGTH })
  .nullable();

export const INVESTIGATION_STATUSES = ['open', 'closed', 'archived'] as const;

/** Whether the source of an investigation can be read as it was: it can, it is no longer in the configuration, or it now points at another database. Decided without reading the source. */
export const INVESTIGATION_SOURCE_STATES = ['available', 'removed', 'repointed'] as const;

export const caseRefSchema = text.refine(holdsNoNulOrLoneSurrogate, { message: 'a case reference has no NUL and no unpaired surrogate' }).refine((value) => codePoints(value) <= MAX_CASE_REF_LENGTH, { message: 'a case reference is at most 100 characters' }).meta({ maxLength: MAX_CASE_REF_LENGTH });

export const startingEntitySchema = z.strictObject({ entityType: text, stableId: text });

export const investigationSchema = z.strictObject({
  id: z.uuid(),
  sourceId: text,
  title: text,
  caseRef: caseRefSchema.nullable(),
  status: z.enum(INVESTIGATION_STATUSES),
  startingEntity: startingEntitySchema.nullable(),
  sourceState: z.enum(INVESTIGATION_SOURCE_STATES),
  createdAt: z.iso.datetime(),
  lastEditedAt: z.iso.datetime(),
  version: z.number().int().min(1),
});

/** The most rows `GET /v1/investigations` returns, and how many it returns when `limit` is left out (a list policy of this product; no source sets it). */
export const MAX_INVESTIGATION_LIST_LIMIT = 100;
export const DEFAULT_INVESTIGATION_LIST_LIMIT = 25;
export const MIN_LIST_TEXT_LENGTH = 2;
export const MAX_LIST_TEXT_LENGTH = 200;

export const INVESTIGATION_LIST_SORTS = ['lastEdited'] as const;

export const listFilterTextSchema = z
  .string()
  .refine(holdsNoNulOrLoneSurrogate, { message: 'filter text has no NUL and no unpaired surrogate' })
  .refine((value) => codePoints(value) >= MIN_LIST_TEXT_LENGTH && codePoints(value) <= MAX_LIST_TEXT_LENGTH, { message: 'filter text is 2 to 200 characters' });

/** `limit` is checked against its bounds by the service, since a limit above the maximum is a budget error and not a malformed request. */
export const investigationListQuerySchema = z.strictObject({
  limit: z
    .string()
    .regex(/^[0-9]{1,18}$/)
    .transform(Number)
    .optional(),
  cursor: z.string().min(1).max(2048).optional(),
  sort: z.enum(INVESTIGATION_LIST_SORTS).optional(),
  status: z.enum(INVESTIGATION_STATUSES).optional(),
  deleted: z.enum(['true', 'false']).optional(),
  oversight: z.enum(['true', 'false']).optional(),
  source: text.optional(),
  q: listFilterTextSchema.optional(),
});

/** `savedAt` is when the named view the draft equals was made. */
export const investigationSaveSchema = z.discriminatedUnion('state', [z.strictObject({ state: z.literal('saved'), savedAt: z.iso.datetime() }), z.strictObject({ state: z.literal('unsaved'), savedAt: z.null() })]);

/** `sourceAlias` is kept for a source taken out of the configuration. */
/** The starting entity of a list row; a deleted row holds its type only, since nothing is read for it and its identifier is not shown. */
const listStartingEntitySchema = z.strictObject({ entityType: text, stableId: text.optional() });

export const investigationListItemSchema = investigationSchema.omit({ startingEntity: true }).extend({ startingEntity: listStartingEntitySchema.nullable(), sourceAlias: text, save: investigationSaveSchema, nodeCount: z.number().int().nonnegative().nullable(), edgeCount: z.number().int().nonnegative().nullable(), deletedAt: z.iso.datetime().optional(), purgeAfter: z.iso.datetime().optional(), owner: z.strictObject({ name: text }).optional(), ...answerTagFields });

/** The most investigations one call of `chatInvestigations` names: the chunk a list of chats asks the application about. */
export const CHAT_INVESTIGATION_IDS_MAX = 200;

/** What the application tells a list of chats about an investigation it names: the title, the case reference, the source and its state, as the investigations list shows them. */
export const chatInvestigationSchema = investigationListItemSchema.pick({ id: true, title: true, caseRef: true, sourceId: true, sourceAlias: true, sourceState: true });
export type ChatInvestigation = z.infer<typeof chatInvestigationSchema>;

const exactCountOf = <S extends string>(scope: S) => z.strictObject({ value: z.number().int().nonnegative(), quality: z.literal('exact'), scope: z.literal(scope) });

/** Postgres counts over the same investigations the list shows, whatever the `limit`: `sources` counts every source among them, a source no longer in the configuration too; `savedViews` counts their named views, with the newest `updated_at` among them or `null` when there is none. `all`, given for a signed-in person, counts theirs of every status, the deleted ones that can still be restored among them, on every source whose grant they hold. */
export const investigationListCountsSchema = z.strictObject({
  investigations: exactCountOf('investigations'),
  sources: exactCountOf('investigation-sources'),
  all: exactCountOf('all-investigations').optional(),
  savedViews: z.strictObject({ count: exactCountOf('named-views'), lastEditedAt: z.iso.datetime().nullable() }),
});

/** A row of the oversight list: the caller's own as `owner`, another person's as `oversight`, without its save and version. Neither carries a count of what it holds. */
const oversightRowSchema = investigationListItemSchema.omit({ nodeCount: true, edgeCount: true, deletedAt: true, purgeAfter: true, owner: true, allowanceTag: true, sourceTag: true, reusable: true }).extend({ owner: z.strictObject({ name: text }) });
export const oversightListItemSchema = z.discriminatedUnion('access', [oversightRowSchema.extend({ access: z.literal('owner') }), oversightRowSchema.omit({ save: true, version: true }).extend({ access: z.literal('oversight') })]);

/** How long a deleted investigation stays restorable, from the configuration. */
export const retentionShownSchema = z.strictObject({ deletedInvestigationsDays: z.number().int().min(1) });

/** `matching` is the exact number of investigations the filters select, taken with the page. */
export const investigationListResponseSchema = z.strictObject({ items: z.array(investigationListItemSchema), nextCursor: z.string().nullable(), counts: investigationListCountsSchema, matching: exactCountOf('investigations-matching'), retention: retentionShownSchema });

/** `GET /v1/investigations?oversight=true`. `counts.investigations` and `counts.sources` are of this list; `counts.savedViews` and `counts.all` stay the caller's own. */
export const oversightListResponseSchema = investigationListResponseSchema.extend({ items: z.array(oversightListItemSchema) });

/** `POST /v1/investigations`: open an entity as an investigation. The entity names its own source so a reference to another source is refused, not read. */
const openRequestBase = { sourceId: text, caseRef: caseRefSchema.optional(), mask: z.boolean().optional() };

/** The entity as a reference the API returned (a token for a keyed entity type, the ID as it is for any other, of any length a body carries). */
export const referenceOpenRequestSchema = z.strictObject({ ...openRequestBase, entity: elementRefSchema.extend({ stableId: referenceTextSchema }) });

/** The entity as a raw value to resolve: for a keyed entity type it is accepted only when the request is not masked. */
export const valueOpenRequestSchema = z.strictObject({ ...openRequestBase, entity: z.strictObject({ sourceId: text, entityType: text, value: referenceValueSchema }) });

export const openInvestigationRequestSchema = z.union([referenceOpenRequestSchema, valueOpenRequestSchema]);

/** The named view a draft was last saved as or restored from; `null` when it never was, or when that view is gone. */
const basedOnViewIdSchema = z.uuid().nullable();

/** The caller's draft as an open answers it: the version the first write sends in `If-Match`, and the two fields a view save or restore changes. */
const openDraftSchema = z.strictObject({ version: z.number().int().min(1), notes: notesSchema, basedOnViewId: basedOnViewIdSchema });

const availableInvestigationSchema = investigationSchema.extend({ sourceState: z.literal('available') });
const unavailableInvestigationSchema = investigationSchema.extend({ sourceState: z.enum(INVESTIGATION_SOURCE_STATES).exclude(['available']) });

/** For a signed-in person, the access an investigation was answered under, and whether what a page read of it under that access may be kept for another open. */
const answeredUnder = { access: accessTagSchema.optional(), reusable: z.boolean().optional(), basis: draftBasisSchema.optional() };

/** An investigation whose source is as it was comes with the entity that was read. One whose source is not (removed or pointing at another database) was resumed, and nothing was read from the source, so there is no entity. */
export const openInvestigationResponseSchema = z.union([
  z.strictObject({ investigation: availableInvestigationSchema, created: z.boolean(), entity: nodeSchema, draft: openDraftSchema, ...answeredUnder }),
  z.strictObject({ investigation: unavailableInvestigationSchema, created: z.literal(false), draft: openDraftSchema, ...answeredUnder }),
]);

const refEntry = z.strictObject({ t: text, id: text });
const edgeFields = { t: text, from: refEntry, to: refEntry, id: text.optional(), ruleId: text.optional() };
const hasOneForm = (edge: { readonly id?: string | undefined; readonly ruleId?: string | undefined }): boolean => edge.id === undefined || edge.ruleId === undefined;
const oneForm = { message: 'a stored relationship has an id, a derived one a rule, an aggregate one neither, and none has both', path: ['ruleId'] };

/** An edge of a stored document: its type and both ends with the entity type of each, because a stable ID is unique per entity type and not across types. An `id` makes it a stored relationship, a `ruleId` a derived one, and neither an aggregate. */
export const edgeEntrySchema = z.strictObject(edgeFields).refine(hasOneForm, oneForm);
const layoutEdgeSchema = z.strictObject({ ...edgeFields, hidden: z.boolean() }).refine(hasOneForm, oneForm);

export const layoutDocumentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  viewport: z.strictObject({ zoom: z.number(), x: z.number(), y: z.number(), canvas: z.strictObject({ width: z.number().positive(), height: z.number().positive() }).optional() }).optional(),
  layout: text,
  nodes: z.array(refEntry.extend({ x: z.number().optional(), y: z.number().optional(), pinned: z.boolean(), hidden: z.boolean(), groupId: text.nullable() })),
  edges: z.array(layoutEdgeSchema),
  /** A group holds a descriptor and member references, never a property value; `collapsed` is optional and a document without it reads as expanded. */
  groups: z.array(z.strictObject({ id: text, label: text, by: text, collapsed: z.boolean().optional(), members: z.array(refEntry) })),
});

/** Whether a stored filter value reads as the kind it is stored with. */
function readsAs(kind: (typeof FILTER_KINDS)[number], value: string): boolean {
  if (value.length === 0 || value.length > MAX_FILTER_TEXT || !holdsNoNulOrLoneSurrogate(value)) return false;
  if (kind === 'text') return true;
  if (kind === 'boolean') return value === 'true' || value === 'false';
  if (kind === 'number') return isDecimalText(value);
  return momentKey(kind, value) !== undefined;
}

interface PropertyFilterEntry {
  readonly key: string;
  readonly on?: 'entity' | 'relationship' | undefined;
  readonly type?: string | undefined;
  readonly kind?: (typeof FILTER_KINDS)[number] | undefined;
  readonly op: string;
  readonly values: readonly string[];
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

/**
 * Why a stored property filter is not well formed, or nothing. An entry of the older shape (no `on`, `type` or `kind`) is not judged here; one of the shape that names its type holds all three, a `type` and `key` of at most 256 characters, an `op` of `in` (one to 20
 * different values, each reading as its kind, no bounds) or `between` (no value, one or both bounds of an ordered kind that read as it, `from` not after `to`).
 */
export function propertyFilterProblem(entry: PropertyFilterEntry): string | undefined {
  const { on, type, kind, op, values, from, to } = entry;
  if (on === undefined && type === undefined && kind === undefined) return from === undefined && to === undefined ? undefined : 'a bound needs the type and kind of the filter';
  if (on === undefined || type === undefined || kind === undefined) return 'on, type and kind go together';
  if (type.length > MAX_FILTER_TEXT || entry.key.length > MAX_FILTER_TEXT) return `a type and a key are at most ${MAX_FILTER_TEXT} characters`;
  if (!holdsNoNulOrLoneSurrogate(type) || !holdsNoNulOrLoneSurrogate(entry.key)) return 'a type and a key hold no NUL and no unpaired surrogate';
  if (op === 'in') {
    if (from !== undefined || to !== undefined) return 'an in filter has no bounds';
    if (values.length === 0 || values.length > MAX_FILTER_VALUES) return `an in filter holds 1 to ${MAX_FILTER_VALUES} values`;
    if (new Set(values).size !== values.length) return 'an in filter holds each value once';
    return values.every((value) => readsAs(kind, value)) ? undefined : `a value does not read as ${kind}`;
  }
  if (op !== 'between') return 'op is in or between';
  if (values.length > 0) return 'a between filter holds no values';
  if (from === undefined && to === undefined) return 'a between filter holds a bound';
  if (!isOrdered(kind)) return `${kind} is not an ordered kind`;
  if ((from !== undefined && !readsAs(kind, from)) || (to !== undefined && !readsAs(kind, to))) return `a bound does not read as ${kind}`;
  if (from !== undefined && to !== undefined && (compareStyleValue({ class: kind, value: from }, kind, to) ?? 0) < 0) return 'from is after to';
  return undefined;
}

/** A property filter of a stored document: the older shape holds `key`, `op` and `values`; the shape that names its type adds `on`, `type` and `kind` and, for a range, `from` and `to`, so two types with a property of one name do not mix. */
export const propertyFilterSchema = z
  .strictObject({
    key: text,
    op: text,
    values: z.array(text),
    on: z.enum(['entity', 'relationship']).optional(),
    type: text.optional(),
    kind: z.enum(FILTER_KINDS).optional(),
    from: text.optional(),
    to: text.optional(),
  })
  .superRefine((entry, context) => {
    const problem = propertyFilterProblem(entry);
    if (problem !== undefined) context.addIssue({ code: 'custom', message: problem, path: ['op'] });
  });

export const queryContextDocumentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  loaded: z.strictObject({ nodes: z.array(refEntry), edges: z.array(edgeEntrySchema) }),
  expansions: z.array(z.strictObject({ from: refEntry, relTypes: z.array(text), neighborTypes: z.array(text), window: z.unknown().nullable(), sort: text, pages: z.number().int().min(1) })),
  filters: z.strictObject({
    entityTypes: z.array(text),
    relTypes: z.array(text),
    time: z.unknown().nullable(),
    properties: z.array(propertyFilterSchema).superRefine((entries, context) => {
      const seen = new Set<string>();
      for (const [at, entry] of entries.entries()) {
        if (entry.on === undefined || entry.type === undefined) continue;
        const identity = JSON.stringify([entry.on, entry.type, entry.key]);
        if (seen.has(identity)) context.addIssue({ code: 'custom', message: 'a property of a type has one filter', path: [at, 'key'] });
        seen.add(identity);
      }
    }),
  }),
});

export const draftSchema = z.strictObject({ version: z.number().int().min(1), layout: layoutDocumentSchema, queryContext: queryContextDocumentSchema, notes: notesSchema, basedOnViewId: basedOnViewIdSchema });

/** The most a stored document may hold, in bytes of its JSON text (data-model §5.2: 1 MB per document). */
export const MAX_DRAFT_DOCUMENT_BYTES = 1_048_576;

/** `PUT /v1/investigations/{id}/draft`; the draft's `version` goes in `If-Match`. */
/** `notes` is required: a client writes back the note it last received, and nothing in a write leaves it out. */
export const draftWriteRequestSchema = z.strictObject({
  layout: layoutDocumentSchema,
  queryContext: queryContextDocumentSchema,
  notes: notesSchema,
  /** For a signed-in person, and required of them: the `basis` of the answer the draft was made from. */
  basis: draftBasisSchema.optional(),
});

/** The new version of the draft, and whether it now equals a named view. */
export const draftWriteResponseSchema = z.strictObject({ version: z.number().int().min(1), save: investigationSaveSchema, notes: notesSchema, basis: draftBasisSchema.optional() });

/** A title as typed: at least one character that is not whitespace, at most `MAX_TITLE_LENGTH` code points, no NUL and no unpaired surrogate. */
export const investigationTitleSchema = z
  .string()
  .refine((value) => value.trim().length > 0, { message: 'a title is not empty or only whitespace' })
  .refine(holdsNoNulOrLoneSurrogate, { message: 'a title has no NUL and no unpaired surrogate' })
  .refine((value) => codePoints(value) <= MAX_TITLE_LENGTH, { message: 'a title is at most 200 characters' })
  .meta({ maxLength: MAX_TITLE_LENGTH });

/** `PUT /v1/investigations/{id}`: the investigation's own version goes in the body as `expectedVersion`. */
export const renameRequestSchema = z.strictObject({ title: investigationTitleSchema, expectedVersion: z.number().int().min(1) });

export const renameResponseSchema = z.strictObject({ investigation: investigationSchema });

/** `POST /v1/investigations/{id}/status`: the status to move to. */
export const statusChangeRequestSchema = z.strictObject({ status: z.enum(INVESTIGATION_STATUSES), expectedVersion: z.number().int().min(1) });

/** The investigation after a status change, with when it was closed and archived (`null` while it is not). */
export const statusChangeResponseSchema = z.strictObject({ investigation: investigationSchema.extend({ closedAt: z.iso.datetime().nullable(), archivedAt: z.iso.datetime().nullable() }) });

/** `DELETE /v1/investigations/{id}`: the guard is the investigation's `version` in `If-Match`. `purgeAfter` is the last moment the investigation can be restored. */
export const deleteInvestigationResponseSchema = z.strictObject({ id: z.uuid(), version: z.number().int().min(1), deletedAt: z.iso.datetime(), purgeAfter: z.iso.datetime() });

/** `POST /v1/investigations/{id}/restore`: the investigation's own version goes in the body as `expectedVersion`. */
export const restoreInvestigationRequestSchema = z.strictObject({ expectedVersion: z.number().int().min(1) });

/** Why a saved property filter is no longer kept after the mapping changed. A filter has exactly one reason, the first that holds in this order; `kind-changed` is the kind the mapping declares for the property not being the one the filter was saved with. A type filter is never dropped: the state saved for a type is kept for when the mapping has it again. */
export const DROPPED_FILTER_REASONS = ['property-removed', 'now-personal', 'not-filterable', 'kind-changed'] as const;

/** The key of a property filter, as it was saved. */
export const droppedFilterSchema = z.strictObject({ name: text, reason: z.enum(DROPPED_FILTER_REASONS) });

/** The items of a draft that the current mapping does not cover: nodes whose entity type is not mapped, and relationships whose type, derived rule or end type is not. They stay in the draft. */
export const unmappedItemsSchema = z.strictObject({ nodes: z.array(refEntry), edges: z.array(edgeEntrySchema) });

export const mappingChangeSchema = z.strictObject({ droppedFilters: z.array(droppedFilterSchema) });

/**
 * `unmapped` is present whenever the source is as it was; `mappingChange` only when the mapping changed since the draft was written; `save` is whether the draft equals a named view, with the time of that view;
 * `savedCheckedList` is whether the caller has a saved checked list of the investigation, present only where the build can tell and the caller may use AI features, and never more than that.
 * `accessChanged` says that the person is shown less of the source than when the draft was saved, and nothing of what.
 */
export const investigationResponseSchema = z.strictObject({ investigation: investigationSchema, draft: draftSchema, save: investigationSaveSchema, unmapped: unmappedItemsSchema.optional(), mappingChange: mappingChangeSchema.optional(), savedCheckedList: z.boolean().optional(), ...answeredUnder, accessChanged: z.literal(true).optional() });

/**
 * `GET /v1/investigations/{id}/oversight`: another person's investigation as an Administrator is shown it, the layout and filters of its newest named view or of the draft where it has none. No version, save state,
 * note, view name or stored count. `access` of the investigation says that this is oversight; `access` beside it is the mark of the decision the answer was made under, as for every read.
 */
export const oversightOpenResponseSchema = z.strictObject({
  investigation: investigationSchema.omit({ version: true }).extend({ owner: z.strictObject({ name: text }), access: z.literal('oversight') }),
  layout: layoutDocumentSchema,
  queryContext: queryContextDocumentSchema,
  unmapped: unmappedItemsSchema.optional(),
  mappingChange: mappingChangeSchema.optional(),
  access: accessTagSchema.optional(),
  reusable: z.boolean().optional(),
});

export type OversightOpenResponse = z.infer<typeof oversightOpenResponseSchema>;
export type Investigation = z.infer<typeof investigationSchema>;
export type OpenInvestigationRequest = z.infer<typeof openInvestigationRequestSchema>;
export type ReferenceOpenRequest = z.infer<typeof referenceOpenRequestSchema>;
export type ValueOpenRequest = z.infer<typeof valueOpenRequestSchema>;
export type OpenDraft = z.infer<typeof openDraftSchema>;
export type OpenInvestigationResponse = z.infer<typeof openInvestigationResponseSchema>;
export type LayoutDocument = z.infer<typeof layoutDocumentSchema>;
export type QueryContextDocument = z.infer<typeof queryContextDocumentSchema>;
export type DraftWriteRequest = z.infer<typeof draftWriteRequestSchema>;
export type DraftWriteResponse = z.infer<typeof draftWriteResponseSchema>;
export type DeleteInvestigationResponse = z.infer<typeof deleteInvestigationResponseSchema>;
export type RestoreInvestigationRequest = z.infer<typeof restoreInvestigationRequestSchema>;
export type RenameRequest = z.infer<typeof renameRequestSchema>;
export type RenameResponse = z.infer<typeof renameResponseSchema>;
export type StatusChangeRequest = z.infer<typeof statusChangeRequestSchema>;
export type StatusChangeResponse = z.infer<typeof statusChangeResponseSchema>;
export type InvestigationResponse = z.infer<typeof investigationResponseSchema>;
export type DroppedFilter = z.infer<typeof droppedFilterSchema>;
export type DroppedFilterReason = (typeof DROPPED_FILTER_REASONS)[number];
export type UnmappedItems = z.infer<typeof unmappedItemsSchema>;
export type MappingChange = z.infer<typeof mappingChangeSchema>;
export type InvestigationListItem = z.infer<typeof investigationListItemSchema>;
export type InvestigationListResponse = z.infer<typeof investigationListResponseSchema>;
export type OversightListItem = z.infer<typeof oversightListItemSchema>;
export type OversightListResponse = z.infer<typeof oversightListResponseSchema>;
export type InvestigationListCounts = z.infer<typeof investigationListCountsSchema>;
export type InvestigationSave = z.infer<typeof investigationSaveSchema>;
export type InvestigationSourceState = (typeof INVESTIGATION_SOURCE_STATES)[number];
