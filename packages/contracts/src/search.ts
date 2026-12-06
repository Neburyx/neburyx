import { z } from 'zod';
import { aggregateSchema, countSchema, elementRefSchema, nodeSchema, propertySchema, storedEdgeRefSchema, truncationSchema } from './graph.js';

/** A stable ID can be one character, so an exact search takes one; the minimum of 2 belongs to type-ahead. */
export const MIN_SEARCH_TEXT_LENGTH = 1;
export const MAX_SEARCH_TEXT_LENGTH = 200;
export const MIN_TYPEAHEAD_TEXT_LENGTH = 2;

/** The most hits a result group shows on one page; a source whose `max_page` is lower shows that many, and a group that has more is a `lowerBound` count of the hits held, with a cursor to the next page. */
export const SEARCH_GROUP_CAP = 25;

/** Why a property is not searched: it has no online index, its index is still building, or its index failed. */
export const SEARCH_DISABLED_REASONS = ['index-unavailable', 'index-building', 'index-failed'] as const;

/** The groups of a search answer, in the order the page shows them. */
export const SEARCH_GROUPS = ['exact', 'related', 'evidence', 'startsWith'] as const;

/** The groups of a search that page and that an Ask resume can continue. */
export const SEARCH_PAGED_GROUPS = ['exact', 'related', 'evidence'] as const;

/** The groups `/v1/search/entities/more` reads the next page of: the paged groups of a search, and the `startsWith` group. */
export const SEARCH_MORE_GROUPS = [...SEARCH_PAGED_GROUPS, 'startsWith'] as const;

/** The match modes a facet counts, and the groups a selection can choose: the order the page shows them. */
export const SEARCH_MATCH_MODES = ['exact', 'related', 'evidence'] as const;

/** What a failure can name: a result group, or the facet read or the relationship context read, neither of which is a result group and is never counted as one. */
export const SEARCH_FAILURE_GROUPS = [...SEARCH_GROUPS, 'facets', 'context'] as const;

/** The scopes of the counts of the facets: the entries of the entity-type facet, of the match-mode facet and the total. */
export const FACET_SCOPES = { entityType: 'search:facet:entityType', matchMode: 'search:facet:matchMode', total: 'search:facet:total' } as const;

/** The codes of a read that fails for one group only; every other failure fails the whole search. */
export const SEARCH_GROUP_FAILURE_CODES = ['QUERY_TIMEOUT', 'SOURCE_BUSY', 'RATE_LIMITED', 'INTERNAL_ERROR'] as const;

const codePoints = (value: string): number => Array.from(value).length;

/** The typed text, counted as characters and not as UTF-16 units, which a length limit of the schema would count. */
export const searchTextSchema = z
  .string()
  .refine((value) => codePoints(value) >= MIN_SEARCH_TEXT_LENGTH && codePoints(value) <= MAX_SEARCH_TEXT_LENGTH, { message: 'search text is 1 to 200 characters' })
  .meta({ minLength: MIN_SEARCH_TEXT_LENGTH, maxLength: MAX_SEARCH_TEXT_LENGTH });

/** The text of a type-ahead lookup: 2 to 200 characters, counted as code points. */
export const typeaheadTextSchema = z
  .string()
  .refine((value) => codePoints(value) >= MIN_TYPEAHEAD_TEXT_LENGTH && codePoints(value) <= MAX_SEARCH_TEXT_LENGTH, { message: 'type-ahead text is 2 to 200 characters' })
  .meta({ minLength: MIN_TYPEAHEAD_TEXT_LENGTH, maxLength: MAX_SEARCH_TEXT_LENGTH });

const requestBase = { sourceId: z.string().min(1), mask: z.boolean().optional() };

const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;

/** The selection of a search: the entity types and the match modes to narrow it to, each a non-empty list of different names, absent when it does not narrow; a name is checked against the source's mapping. */
const selection = {
  entityTypes: z.array(z.string().min(1)).min(1).refine(unique, { message: 'an entity type is chosen once' }).optional(),
  matchModes: z.array(z.enum(SEARCH_MATCH_MODES)).min(1).refine(unique, { message: 'a match mode is chosen once' }).optional(),
};

/** `POST /v1/search/entities`: one source, one text, optionally with the `pii` fields masked and narrowed to chosen entity types and match modes. With `typeahead` the text is 2 to 200 characters and no selection is taken. `startsWith` on a full request adds the `startsWith` group to the answer; it is for an unmasked search of 2 or more characters. */
export const searchRequestSchema = z.union([
  z.strictObject({ ...requestBase, ...selection, text: searchTextSchema, typeahead: z.literal(false).optional(), startsWith: z.boolean().optional() }),
  /** Asked for by the canvas Search tool only: adds the `startsWith` group to the answer. */
  z.strictObject({ ...requestBase, text: typeaheadTextSchema, typeahead: z.literal(true) }),
]);

/** The cursor of a group's next page: present only when the read found more than the page. It is opaque and signed for this source, person, group, text and selection; another request cannot use it. */
const nextCursorSchema = z.string().min(1);

const droppedCount = z.number().int().nonnegative();

/** The rows the normalize stage left out, by reason. */
export const droppedSchema = z.strictObject({ 'not-mapped': droppedCount, 'ambiguous-type': droppedCount, 'no-stable-id': droppedCount, 'end-not-shown': droppedCount.optional(), 'end-missing': droppedCount.optional(), 'no-mapping-row': droppedCount.optional(), 'stable-id-over-bound': droppedCount.optional() });

/**
 * A property of an entity type that is not searched, with why; the type's other properties are searched. `typeSearched` is false when none of the type's properties is searched, so the type itself is
 * not searched: every entry of that type says so, and each names its own property and reason.
 */
export const disabledTypeSchema = z.strictObject({ entityType: z.string().min(1), property: z.string().min(1), reason: z.enum(SEARCH_DISABLED_REASONS), typeSearched: z.boolean() });

const disabledTypesSchema = z.array(disabledTypeSchema).superRefine((entries, context) => {
  const named = new Set(entries.map((entry) => JSON.stringify([entry.entityType, entry.property])));
  if (named.size !== entries.length) context.addIssue({ code: 'custom', message: 'a property of a type is named once' });
  const searched = new Map<string, boolean>();
  for (const entry of entries) {
    if (searched.get(entry.entityType) === !entry.typeSearched) context.addIssue({ code: 'custom', message: 'every entry of a type says the same of whether the type is searched' });
    searched.set(entry.entityType, entry.typeSearched);
  }
});

const knownCountSchema = z.strictObject({ value: z.number().int().nonnegative(), quality: z.enum(['exact', 'lowerBound']), scope: z.string().min(1) });
const unreadCountSchema = z.strictObject({ quality: z.literal('unknown'), scope: z.string().min(1) });

/** The count of a result group: exact when the group has no next page, a lower bound of the hits held when it has one, or unknown (no value) for a group whose read failed. */
const groupCountSchema = z.union([knownCountSchema, unreadCountSchema]);

function facetCountSchema<Scope extends string>(scope: Scope) {
  return z.union([
    z.strictObject({ value: z.number().int().nonnegative(), quality: z.enum(['exact', 'lowerBound']), scope: z.literal(scope) }),
    z.strictObject({ quality: z.literal('unknown'), scope: z.literal(scope) }),
  ]);
}

/**
 * The size of the match set of the typed text, whatever is selected, as bounded probes of one read: an entry for each entity type that has an eligible `search` or `reference` target (the entities of that
 * type matched by either, each counted once), an entry for each match mode that has an eligible target (distinct entities for `exact` and `related`, supporting relationships for `evidence`) and the
 * total of the entities matched by any target. Every count is exact up to and including the source's count cap (`heavy_op_threshold`) and a lower bound of the cap above it, so it says how far the pages
 * of a group go; none is a sum of the others, and an exact count is never lower than the hits its group holds in the same answer.
 */
export const facetsSchema = z.union([
  z.strictObject({ searchable: z.literal(false) }),
  z.strictObject({
    searchable: z.literal(true),
    total: facetCountSchema(FACET_SCOPES.total),
    entityType: z.array(z.strictObject({ entityType: z.string().min(1), count: facetCountSchema(FACET_SCOPES.entityType) })),
    matchMode: z.array(z.strictObject({ mode: z.enum(SEARCH_MATCH_MODES), count: facetCountSchema(FACET_SCOPES.matchMode) })),
  }),
]);

/** The selection the answer was made for: the entity types and the match modes asked for, each empty when the request did not narrow by it. */
export const filtersSchema = z.strictObject({ entityTypes: z.array(z.string().min(1)), matchModes: z.array(z.enum(SEARCH_MATCH_MODES)) });

/** A group whose read failed while the other group's was answered: the group has no hits and an `unknown` count, and a retry repeats the whole search. */
export const groupFailureSchema = z.strictObject({
  group: z.enum(SEARCH_FAILURE_GROUPS),
  code: z.enum(SEARCH_GROUP_FAILURE_CODES),
  /** The budget of a read that timed out, in milliseconds. */
  timeoutMs: z.number().int().positive().optional(),
});

/**
 * A hit whose stable ID property is missing, empty or not a usable ID (a float, an integer beyond the safe range, another type): it is listed in its group, counted, and paged with the other hits, with
 * its entity type, its title and its shown properties (masked as a node's are), and it holds no reference, no cursor and no element ID, so it cannot be opened or added.
 */
export const unreferencedHitSchema = z.strictObject({
  entityType: z.string().min(1),
  title: z.string(),
  properties: z.array(propertySchema),
  /** `no-stable-id` when the record holds no usable stable ID; `stable-id-over-bound` when its stable ID is longer than the product's fixed cap (`MAX_STABLE_ID_BYTES`, 400 UTF-8 bytes, whatever the source's `max_value_bytes`), so it cannot be a reference. */
  reason: z.enum(['no-stable-id', 'stable-id-over-bound']),
  titleTruncated: truncationSchema.optional(),
  /** True when the gate masked the hit: it built the title from the mask of a personal-data field, or every property it shows is masked; false when it did not. A new answer always says which; an older or stored one has no field. A masked hit carries no `titleTruncated`. */
  masked: z.boolean().optional(),
});

/** The unreferenced hits of a group's page, in the order they were read; present only when there is one. The group's `dropped['no-stable-id']` and `dropped['stable-id-over-bound']` count them by reason. */
const unreferencedListSchema = z.array(unreferencedHitSchema).min(1).optional();

/**
 * How a related record is related to the record searched for: one stored relationship between the two, read from the related record's side. `direction` is `out` when the relationship leaves the related
 * record and `in` when it enters it; `with` is the reference of the exact match it is related to, which the answer also holds in `exact`. It holds no property value of either record.
 */
export const relationshipContextSchema = z.strictObject({ relationshipType: z.string().min(1), direction: z.enum(['out', 'in']), with: elementRefSchema });

const sameRef = (left: z.infer<typeof elementRefSchema>, right: z.infer<typeof elementRefSchema> | undefined): boolean =>
  right !== undefined && left.sourceId === right.sourceId && left.entityType === right.entityType && left.stableId === right.stableId;

/** The `search` properties of one entity of the exact group that hold the typed text, as the search matched them; empty when none can be named. The entry holds the entity's reference and property names only, never a value. */
export const exactMatchSchema = z.strictObject({ ref: elementRefSchema, matchedProperties: z.array(z.string().min(1)) });

/** A record that holds the searched ID in a `reference` property. The related read adds nothing to `exact` or to its count; an entity that is also an exact match through its own `search` property is in both groups. */
export const relatedHitSchema = z.strictObject({
  node: nodeSchema,
  /** The `reference` properties of the record that hold the typed text, as the search matched them; empty when none can be named. */
  matchedProperties: z.array(z.string().min(1)),
  /** The relationship context of the record, absent when it has none to show (no stored relationship to an exact match, or the context was not read). */
  context: relationshipContextSchema.optional(),
});

/** The related records of a search: the records whose `reference` properties hold the typed text, from one read of their own. */
export const relatedGroupSchema = z.strictObject({
  hits: z.array(relatedHitSchema),
  unreferenced: unreferencedListSchema,
  /** The hits held, the unreferenced ones too: exact when the group has no next page, a lower bound when the read found more, unknown for a group whose read failed. */
  count: groupCountSchema,
  /** False when the group had no property to read (no `reference` property, or only personal-data ones while masked, or every type left out). */
  searchable: z.boolean(),
  disabledTypes: disabledTypesSchema,
  nextCursor: nextCursorSchema.optional(),
  /** The relationship context of the group: present only when a type's pairs were left out of the context read because its `stable_id` index is not online (the `property` is that index's property, the reason why). */
  context: z.strictObject({ disabledTypes: disabledTypesSchema }).optional(),
});

const rowSchema = { relationshipType: z.string().min(1), from: z.string().min(1), to: z.string().min(1) };

/** An evidence property of a relationship mapping row that the evidence group does not search, named with the row (its relationship type and the entity types of its ends) and why its index is not online. */
export const disabledRelationshipSchema = z.strictObject({ ...rowSchema, property: z.string().min(1), reason: z.enum(SEARCH_DISABLED_REASONS) });

/** A rule of the mapping that uses the hit's relationship type: configured, not proof that the relationship supports a derived relationship. */
export const evidenceRuleSchema = z.strictObject({ ruleId: z.string().min(1), ruleVersion: z.number().int().positive() });

/** One evidence value of a relationship: the value of an evidence property as text, or, for a value that is neither text nor a number, the property that holds it, marked `unreadable`. */
export const evidenceRecordSchema = z.union([z.strictObject({ sourceRecordId: z.string().min(1) }), z.strictObject({ property: z.string().min(1), unreadable: z.literal(true) })]);

const evidenceRecordsSchema = z.array(evidenceRecordSchema).min(1);

/** A stored relationship that carries the searched record ID in an evidence property: its reference, the values of all its evidence properties and the configured rules that use its type. */
export const storedEvidenceHitSchema = z.strictObject({
  supports: storedEdgeRefSchema,
  records: evidenceRecordsSchema,
  rules: z.array(evidenceRuleSchema),
});

/**
 * One relationship of an aggregate that carries the searched record ID: the evidence records it holds and, when the mapping names one, when it was observed. It has no ID of its own: the element ID
 * of the source's database never leaves the server (a member is told apart by its place among the members, and a page continues from a position the signed cursor holds).
 */
export const aggregateMemberSchema = z.strictObject({ records: evidenceRecordsSchema, observedAt: z.string().min(1).optional() });

/**
 * The relationships of a type with no `stable_id` between two entities that carry the searched record ID: the aggregate (the type and both ends), its members on this page,
 * and their number, a lower bound when more may be on another page.
 */
export const aggregateEvidenceHitSchema = z
  .strictObject({
    aggregate: aggregateSchema,
    members: z.array(aggregateMemberSchema).min(1),
    memberCount: countSchema,
    rules: z.array(evidenceRuleSchema),
  })
  .superRefine((hit, context) => {
    if ((hit.memberCount.quality !== 'exact' && hit.memberCount.quality !== 'lowerBound') || hit.memberCount.value !== hit.members.length) {
      context.addIssue({ code: 'custom', message: 'the member count is the members listed, exact or a lower bound', path: ['memberCount'] });
    }
  });

export const evidenceHitSchema = z.union([storedEvidenceHitSchema, aggregateEvidenceHitSchema]);

/** The relationships a list of evidence hits holds: one for a stored hit, its members for an aggregate; the evidence counts count these. */
export const relationshipsOf = (hits: readonly z.infer<typeof evidenceHitSchema>[]): number => hits.reduce((sum, hit) => sum + ('members' in hit ? hit.members.length : 1), 0);

/** The evidence records of a search: the relationships whose evidence properties hold the typed text, from one read of their own. */
export const evidenceGroupSchema = z.strictObject({
  hits: z.array(evidenceHitSchema),
  /** The supporting relationships held (a stored hit is one, an aggregate its members): exact when the group has no next page, a lower bound when the read found more, unknown for a group whose read failed. */
  count: groupCountSchema,
  /** False when the group had no relationship row to read (no evidence property, every row left out, or a type-ahead request). */
  searchable: z.boolean(),
  disabledRelationshipTypes: z.array(disabledRelationshipSchema),
  nextCursor: nextCursorSchema.optional(),
});

/** The `search` properties of one entity of the starts-with group whose text value starts with the typed text, with the mode of the match, as the server worked it out from the redacted node and the targets of the prefix read. Empty when none can be named (a cut value whose kept start is shorter than the text, for one). It holds the entity's reference and property names only, never a value. */
export const prefixMatchSchema = z.strictObject({ ref: elementRefSchema, matchedProperties: z.array(z.string().min(1)), mode: z.literal('prefix') });

/**
 * The entities whose `search` property starts with the typed text and are not in the exact group; a lower bound when more were read than the cap, never counted as exact matches. Its next page, when
 * there is one, is read from `nextCursor` in the order of the matched value.
 */
export const startsWithGroupSchema = z.strictObject({
  nodes: z.array(nodeSchema),
  /** One entry for each entity of `nodes`, in the same order; absent in an answer of a server that did not name them. */
  matches: z.array(prefixMatchSchema).optional(),
  unreferenced: unreferencedListSchema,
  /** The hits held, the unreferenced ones too. */
  count: groupCountSchema,
  /** The cursor of the group's next page: present only when the read found more than the page and the position could be signed. */
  nextCursor: nextCursorSchema.optional(),
  /** The properties whose matches are on this first page only, because no index of theirs serves an order: the group does not page through them. Absent when there is none. */
  notPaged: z.array(z.strictObject({ entityType: z.string().min(1), property: z.string().min(1) })).optional(),
  dropped: droppedSchema,
  warnings: z.array(z.string()),
});

export const searchResultSchema = z
  .strictObject({
    sourceId: z.string().min(1),
    exact: z.array(nodeSchema),
    /** One entry for each entity of `exact`, in the same order: the `search` properties that hold the typed text. */
    exactMatches: z.array(exactMatchSchema),
    /** The unreferenced hits of the exact group; `counts.exact` includes them. */
    exactUnreferenced: unreferencedListSchema,
    /** The most hits the group shows for this source: 25, or the source's `max_page` when that is lower. */
    cap: z.number().int().positive(),
    /** False when no property was left to search (every type left out, or only personal-data properties while masked), so the answer is not a search that found nothing. */
    searchable: z.boolean(),
    counts: z.strictObject({ exact: groupCountSchema }),
    /** The cursor of the exact group's next page. */
    exactNextCursor: nextCursorSchema.optional(),
    disabledTypes: disabledTypesSchema,
    related: relatedGroupSchema,
    evidence: evidenceGroupSchema,
    /** The groups whose read failed while another group's was answered; empty when every read answered. */
    failures: z.array(groupFailureSchema),
    dropped: droppedSchema,
    warnings: z.array(z.string()),
    elapsedMs: z.number().int().nonnegative(),
    /** Present when the request asked for it (a type-ahead request, or a full request with `startsWith`) and an exact target was read; absent otherwise. */
    startsWith: startsWithGroupSchema.optional(),
    /** The counts of the whole match set; present in every answer to a full request, absent in a type-ahead answer. */
    facets: facetsSchema.optional(),
    /** The selection the answer was made for; present in every answer to a full request, absent in a type-ahead answer. */
    filters: filtersSchema.optional(),
  })
  .superRefine((result, context) => {
    const failedAll = new Set(result.failures.map((failure) => failure.group));
    const failed = new Set([...failedAll].filter((group) => group !== 'facets' && group !== 'context'));
    if (result.exactMatches.length !== result.exact.length || result.exactMatches.some((entry, place) => !sameRef(entry.ref, result.exact[place]?.ref))) {
      context.addIssue({ code: 'custom', message: 'the matched properties are one entry for each exact match, in the same order', path: ['exactMatches'] });
    }
    const exactKeys = new Set(result.exact.map((node) => JSON.stringify([node.ref.sourceId, node.ref.entityType, node.ref.stableId])));
    const contexts = result.related.hits.flatMap((hit) => (hit.context === undefined ? [] : [hit.context]));
    if (contexts.some((entry) => !exactKeys.has(JSON.stringify([entry.with.sourceId, entry.with.entityType, entry.with.stableId])))) context.addIssue({ code: 'custom', message: 'a relationship context names an exact match of the answer', path: ['related', 'hits'] });
    if (failedAll.has('context')) {
      if (result.exact.length === 0 || result.related.hits.length === 0) context.addIssue({ code: 'custom', message: 'a relationship context read that failed was made, so the exact and related groups hold hits', path: ['failures'] });
      if (contexts.length > 0) context.addIssue({ code: 'custom', message: 'a hit holds no relationship context when its read failed', path: ['related', 'hits'] });
    }
    if (failedAll.size !== result.failures.length) context.addIssue({ code: 'custom', message: 'a group fails once', path: ['failures'] });
    const read = (result.searchable ? 1 : 0) + (result.related.searchable ? 1 : 0) + (result.evidence.searchable ? 1 : 0) + (result.startsWith !== undefined && result.searchable ? 1 : 0);
    if (result.related.context !== undefined && result.related.context.disabledTypes.length === 0) context.addIssue({ code: 'custom', message: 'the relationship context lists disabled types only when there is one', path: ['related', 'context'] });
    if (failed.size > 0 && failed.size >= read) context.addIssue({ code: 'custom', message: 'when every group read failed the search failed as a whole and has no answer', path: ['failures'] });
    const unread = [
      ...(failed.has('exact') && !result.searchable ? ['exact'] : []),
      ...(failed.has('related') && !result.related.searchable ? ['related'] : []),
      ...(failed.has('evidence') && !result.evidence.searchable ? ['evidence'] : []),
    ];
    if (unread.length > 0) context.addIssue({ code: 'custom', message: 'a group that was not read cannot have failed', path: ['failures'] });
    const paged: readonly (readonly [string, string | undefined, z.infer<typeof groupCountSchema> | undefined])[] = [
      ['exactNextCursor', result.exactNextCursor, result.counts.exact],
      ['related', result.related.nextCursor, result.related.count],
      ['evidence', result.evidence.nextCursor, result.evidence.count],
      ['startsWith', result.startsWith?.nextCursor, result.startsWith?.count],
    ];
    for (const [path, cursor, count] of paged) {
      if (cursor !== undefined && count?.quality !== 'lowerBound') context.addIssue({ code: 'custom', message: 'a group with a next page has a lower-bound count', path: [path] });
    }
    if ((result.counts.exact.quality === 'unknown') !== failed.has('exact') || (failed.has('exact') && (result.exact.length > 0 || result.exactUnreferenced !== undefined))) {
      context.addIssue({ code: 'custom', message: 'the exact count is unknown, and the group empty, exactly when its read failed', path: ['counts', 'exact'] });
    }
    if ((result.related.count.quality === 'unknown') !== failed.has('related') || (failed.has('related') && (result.related.hits.length > 0 || result.related.unreferenced !== undefined))) {
      context.addIssue({ code: 'custom', message: 'the related count is unknown, and the group empty, exactly when its read failed', path: ['related', 'count'] });
    }
    if ((result.evidence.count.quality === 'unknown') !== failed.has('evidence') || (failed.has('evidence') && result.evidence.hits.length > 0)) {
      context.addIssue({ code: 'custom', message: 'the evidence count is unknown, and the group empty, exactly when its read failed', path: ['evidence', 'count'] });
    }
    if (result.startsWith === undefined && failed.has('startsWith')) context.addIssue({ code: 'custom', message: 'a startsWith failure needs the startsWith group', path: ['failures'] });
    if ((result.facets === undefined) !== (result.filters === undefined)) context.addIssue({ code: 'custom', message: 'the facets and the filters come together', path: ['facets'] });
    if (result.facets === undefined && result.startsWith === undefined) context.addIssue({ code: 'custom', message: 'an answer with no startsWith group holds the facets and the filters', path: ['facets'] });
    if (result.facets === undefined && failedAll.has('facets')) context.addIssue({ code: 'custom', message: 'an answer with no facets reads none, so none fails', path: ['failures'] });
    const facetsFailed = failedAll.has('facets');
    if (result.facets !== undefined) {
      const unreadTotal = result.facets.searchable && result.facets.total.quality === 'unknown';
      if (facetsFailed !== unreadTotal) context.addIssue({ code: 'custom', message: 'the facet total is unknown, and the facets empty, exactly when the facet read failed', path: ['facets', 'total'] });
      if (facetsFailed && (!result.facets.searchable || result.facets.entityType.length > 0 || result.facets.matchMode.length > 0)) {
        context.addIssue({ code: 'custom', message: 'a failed facet read has searchable facets with no entries', path: ['facets'] });
      }
      if (result.facets.searchable && !facetsFailed) {
        const unknown = [result.facets.total, ...result.facets.entityType.map((entry) => entry.count), ...result.facets.matchMode.map((entry) => entry.count)].some((count) => count.quality === 'unknown');
        if (unknown) context.addIssue({ code: 'custom', message: 'a facet count is unknown only when the facet read failed', path: ['facets'] });
      }
    }
    if (result.facets !== undefined && result.facets.searchable) {
      if (new Set(result.facets.entityType.map((entry) => entry.entityType)).size !== result.facets.entityType.length) context.addIssue({ code: 'custom', message: 'an entity type has one facet entry', path: ['facets', 'entityType'] });
      if (new Set(result.facets.matchMode.map((entry) => entry.mode)).size !== result.facets.matchMode.length) context.addIssue({ code: 'custom', message: 'a match mode has one facet entry', path: ['facets', 'matchMode'] });
    }
    if (result.startsWith !== undefined && ((result.startsWith.count.quality === 'unknown') !== failed.has('startsWith') || (failed.has('startsWith') && (result.startsWith.nodes.length > 0 || result.startsWith.unreferenced !== undefined)))) {
      context.addIssue({ code: 'custom', message: 'the startsWith count is unknown, and the group empty, exactly when its read failed', path: ['startsWith', 'count'] });
    }
  });

/**
 * `POST /v1/search/entities/more`: the next page of one group of a search, from the `nextCursor` that group's last page gave. The text, the mask and the entity types are those of the search the cursor
 * came from; a cursor of another group, text, selection, source or person is refused as `CURSOR_INVALIDATED`. The entity types narrow the `exact` and `related` groups as in the search. The `startsWith`
 * group pages in the order of the matched value, and its entity types narrow it as the search's selection did.
 */
export const searchMoreRequestSchema = z
  .strictObject({
    ...requestBase,
    text: searchTextSchema,
    group: z.enum(SEARCH_MORE_GROUPS),
    cursor: nextCursorSchema,
    entityTypes: selection.entityTypes,
    /**
     * Only for the `related` group: the references of the exact matches the person holds, at most the cap, so the page's records can show how they are related to them. The server checks that they are
     * references of entities of the source, not that they are exact matches of this search. Absent or empty, the page's records hold no relationship context.
     */
    exactRefs: z.array(elementRefSchema).max(SEARCH_GROUP_CAP).optional(),
  })
  .superRefine((request, context) => {
    if (request.exactRefs !== undefined && request.group !== 'related') context.addIssue({ code: 'custom', message: 'only the related group takes exact matches', path: ['exactRefs'] });
  });

const moreBase = {
  sourceId: z.string().min(1),
  /**
   * The group's count: the hits of every page read so far (the first page, the pages before this one and this one), the unreferenced ones too and, for `evidence`, each supporting relationship
   * (a stored hit is one, an aggregate its members). A lower bound when there is a next page, exact when this is the last; unknown when the read failed. The hits of the earlier pages travel in the
   * signed cursor, so a client shows this count as it is and does not add pages up.
   */
  count: groupCountSchema,
  nextCursor: nextCursorSchema.optional(),
  dropped: droppedSchema,
  warnings: z.array(z.string()),
  /** The read of this page failed with a code of its group: no hit, an unknown count and no cursor; the cursor the request sent can be sent again. */
  failure: groupFailureSchema.optional(),
};

/** The next page of one group, in that group's own shape: entities for `exact`, related records for `related`, supporting relationships for `evidence`. */
export const searchMoreResultSchema = z
  .discriminatedUnion('group', [
    z.strictObject({ ...moreBase, group: z.literal('exact'), nodes: z.array(nodeSchema), matches: z.array(exactMatchSchema), unreferenced: unreferencedListSchema }),
    z.strictObject({
      ...moreBase,
      group: z.literal('related'),
      hits: z.array(relatedHitSchema),
      unreferenced: unreferencedListSchema,
      /** The read of the relationship context of this page failed with a code of its own: the page keeps its hits, count and cursor, and no hit holds a context. `failure` keeps its meaning. */
      contextFailure: groupFailureSchema.optional(),
      /** The types whose pairs this page's context read left out because their `stable_id` index is not online, as the first page names them; absent when there is none. */
      context: z.strictObject({ disabledTypes: disabledTypesSchema }).optional(),
    }),
    z.strictObject({ ...moreBase, group: z.literal('evidence'), hits: z.array(evidenceHitSchema) }),
  ])
  .superRefine((result, context) => {
    if (result.group === 'exact' && (result.matches.length !== result.nodes.length || result.matches.some((entry, place) => !sameRef(entry.ref, result.nodes[place]?.ref)))) {
      context.addIssue({ code: 'custom', message: 'the matched properties are one entry for each node of the page, in the same order', path: ['matches'] });
    }
    if ('contextFailure' in result && result.contextFailure !== undefined) {
      if (result.contextFailure.group !== 'context') context.addIssue({ code: 'custom', message: 'a context failure is named for the context read', path: ['contextFailure', 'group'] });
      if (result.failure !== undefined || result.hits.length === 0 || result.hits.some((hit) => hit.context !== undefined)) context.addIssue({ code: 'custom', message: 'a page whose context read failed keeps its hits, holds no context and did not fail itself', path: ['contextFailure'] });
    }
    if ('context' in result && result.context !== undefined && result.context.disabledTypes.length === 0) context.addIssue({ code: 'custom', message: 'the relationship context lists disabled types only when there is one', path: ['context'] });
    const held = ('nodes' in result ? result.nodes.length : result.group === 'evidence' ? relationshipsOf(result.hits) : result.hits.length) + ('unreferenced' in result ? (result.unreferenced?.length ?? 0) : 0);
    if (result.failure !== undefined) {
      if (result.failure.group !== result.group) context.addIssue({ code: 'custom', message: 'a page fails for its own group', path: ['failure', 'group'] });
      if (held > 0 || result.count.quality !== 'unknown' || result.nextCursor !== undefined) context.addIssue({ code: 'custom', message: 'a failed page has no hit, an unknown count and no cursor', path: ['failure'] });
      return;
    }
    if (result.count.quality === 'unknown') context.addIssue({ code: 'custom', message: 'the count of a page is unknown only when its read failed', path: ['count'] });
    if (result.nextCursor !== undefined && result.count.quality !== 'lowerBound') context.addIssue({ code: 'custom', message: 'a page with a next page has a lower-bound count', path: ['count'] });
  });

/** The next page of the `startsWith` group: entities, each with the properties that start with the text when the server named them, the unreferenced hits and the group's count so far. */
export const startsWithMoreResultSchema = z
  .strictObject({ ...moreBase, group: z.literal('startsWith'), nodes: z.array(nodeSchema), matches: z.array(prefixMatchSchema).optional(), unreferenced: unreferencedListSchema })
  .superRefine((result, context) => {
    if (result.matches !== undefined && (result.matches.length !== result.nodes.length || result.matches.some((entry, place) => !sameRef(entry.ref, result.nodes[place]?.ref)))) {
      context.addIssue({ code: 'custom', message: 'the matched properties are one entry for each node of the page, in the same order', path: ['matches'] });
    }
    const held = result.nodes.length + (result.unreferenced?.length ?? 0);
    if (result.failure !== undefined) {
      if (result.failure.group !== 'startsWith') context.addIssue({ code: 'custom', message: 'a page fails for its own group', path: ['failure', 'group'] });
      if (held > 0 || result.count.quality !== 'unknown' || result.nextCursor !== undefined) context.addIssue({ code: 'custom', message: 'a failed page has no hit, an unknown count and no cursor', path: ['failure'] });
      return;
    }
    if (result.count.quality === 'unknown') context.addIssue({ code: 'custom', message: 'the count of a page is unknown only when its read failed', path: ['count'] });
    if (result.nextCursor !== undefined && result.count.quality !== 'lowerBound') context.addIssue({ code: 'custom', message: 'a page with a next page has a lower-bound count', path: ['count'] });
  });

/** What `/v1/search/entities/more` answers: the next page of a paged group of a search, or of the `startsWith` group. */
export const searchMoreAnswerSchema = z.union([searchMoreResultSchema, startsWithMoreResultSchema]);

export type SearchRequest = z.infer<typeof searchRequestSchema>;
export type SearchMoreRequest = z.infer<typeof searchMoreRequestSchema>;
export type SearchMoreResult = z.infer<typeof searchMoreResultSchema>;
export type StartsWithMoreResult = z.infer<typeof startsWithMoreResultSchema>;
export type SearchMoreAnswer = z.infer<typeof searchMoreAnswerSchema>;
export type SearchResult = z.infer<typeof searchResultSchema>;
export type DisabledType = z.infer<typeof disabledTypeSchema>;
export type ExactMatch = z.infer<typeof exactMatchSchema>;
export type PrefixMatch = z.infer<typeof prefixMatchSchema>;
export type RelatedHit = z.infer<typeof relatedHitSchema>;
export type RelationshipContext = z.infer<typeof relationshipContextSchema>;
export type UnreferencedHit = z.infer<typeof unreferencedHitSchema>;
export type RelatedGroup = z.infer<typeof relatedGroupSchema>;
export type EvidenceHit = z.infer<typeof evidenceHitSchema>;
export type StoredEvidenceHit = z.infer<typeof storedEvidenceHitSchema>;
export type AggregateEvidenceHit = z.infer<typeof aggregateEvidenceHitSchema>;
export type AggregateMember = z.infer<typeof aggregateMemberSchema>;
export type EvidenceRecord = z.infer<typeof evidenceRecordSchema>;
export type EvidenceGroup = z.infer<typeof evidenceGroupSchema>;
export type DisabledRelationship = z.infer<typeof disabledRelationshipSchema>;
export type StartsWithGroup = z.infer<typeof startsWithGroupSchema>;
export type GroupFailure = z.infer<typeof groupFailureSchema>;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];
export type SearchPagedGroup = (typeof SEARCH_PAGED_GROUPS)[number];
export type SearchMoreGroup = (typeof SEARCH_MORE_GROUPS)[number];
export type SearchFailureGroup = (typeof SEARCH_FAILURE_GROUPS)[number];
export type SearchMatchMode = (typeof SEARCH_MATCH_MODES)[number];
export type Facets = z.infer<typeof facetsSchema>;
export type SearchFilters = z.infer<typeof filtersSchema>;
