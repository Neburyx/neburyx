import { typeaheadTextSchema } from '@neburyx/contracts';
import { z } from 'zod';
import type { TemplateDefinition } from '../catalog.js';
import type { CursorPosition } from '../cursor/codec.js';
import type { EntityKeyRef, Item, Row } from '../types.js';
import { normalizeSearch, targetsOf, targetsSchema } from './search-exact.js';
import { afterLastRow, ENTITY_TYPES_COLUMN, isNormalized } from './search-template.js';

export const SEARCH_PREFIX_ID = 'entity-search-prefix';

/** The sort a prefix cursor binds: the matched value, then the element ID. */
const PREFIX_SORT = 'matchedValue';

/** The column of a prefix row that holds the value the target matched: the position of the page after this one is read from it and it never reaches an answer. */
const MATCHED_COLUMN = 'matched';

const BRANCH_RETURN = `RETURN n, n.@property AS ${MATCHED_COLUMN}, @entityType AS entityType`;
const PREFIX_FILTER = 'n.@property STARTS WITH $text AND n.@property <> $text';

/** The first string after every string that starts with `text`: its last code point raised by one (past the surrogate range), a code point at the top of the range dropped and the one before it raised; absent for a text of nothing else. */
export function prefixUpperBoundOf(text: string): string | undefined {
  const points = [...text];
  for (let last = points.pop(); last !== undefined; last = points.pop()) {
    const point = last.codePointAt(0) ?? 0;
    if (point < MAX_CODE_POINT) return points.join('') + String.fromCodePoint(point === LAST_BEFORE_SURROGATES ? FIRST_AFTER_SURROGATES : point + 1);
  }
  return undefined;
}
const MAX_CODE_POINT = 0x10ffff;
const LAST_BEFORE_SURROGATES = 0xd7ff;
const FIRST_AFTER_SURROGATES = 0xe000;

/**
 * A target served by a RANGE index or a constraint reads in the order of the matched value, which the index serves, so a page reads at most one more than the page for each target and the next page
 * starts after the last value shown: first the rest of the entities that share that value (in element ID order), then the values after it, in value then element ID order. The values after it are
 * bounded on both sides by plain comparisons (`$upper` is the first string past every string that starts with the text): one range seek, where `STARTS WITH` next to a lower bound would read from the
 * start of the prefix on every page. The number of entities that share one value is the only part of the read that depends on the data.
 */
const ORDERED_BRANCH = [
  `MATCH (n:@label) WHERE $cursor IS NOT NULL AND n.@property = $cursor.value AND elementId(n) > $cursor.after@visible WITH n ORDER BY elementId(n) LIMIT $limit + 1 ${BRANCH_RETURN}`,
  `MATCH (n:@label) WHERE n.@property > coalesce($cursor.value, $text) AND n.@property < $upper@visible WITH n ORDER BY n.@property, elementId(n) LIMIT $limit + 1 ${BRANCH_RETURN}`,
].join(' UNION ');

/** A target served by a TEXT index alone has no order, so it is read capped on the first page only and has no next page (the answer names it). */
const UNORDERED_BRANCH = `MATCH (n:@label) WHERE $cursor IS NULL AND ${PREFIX_FILTER}@visible WITH n LIMIT $limit + 1 ${BRANCH_RETURN}`;

const LOWEST_COLUMN = 'lowest';

/**
 * Matches the start of each target property against the whole typed text, as stored and case-sensitive, with no function on the property, so an index seeks it. A value equal to the text is left out
 * because it belongs to the exact group; the filter sits before the branch's limit, so it does not use up the branch's rows. The text is a parameter and never a pattern. A stored integer is never
 * matched by a prefix of its digits. It pages by the matched value and then the element ID (`PREFIX_SORT`): each branch and the combined result are cut at `$limit + 1` in that order, so a common
 * prefix does not make the source read every match. The exception is a person an entity type is hidden from: a match that also carries its label is left out after the index has found it and before the
 * limit, so when many do, a page can read every match, within the source's query timeout. An entity matched through two properties is placed by the lowest of its values and may come again on a later
 * page, through the other.
 */
export const searchPrefixTemplate: TemplateDefinition = {
  id: SEARCH_PREFIX_ID,
  version: '2',
  auditAction: 'entity.search',
  cypher: `CALL { @searchBranches(targets) } WITH n, collect(DISTINCT entityType) AS ${ENTITY_TYPES_COLUMN}, min(${MATCHED_COLUMN}) AS ${LOWEST_COLUMN} ORDER BY ${LOWEST_COLUMN}, elementId(n) LIMIT $limit + 1 RETURN n, ${ENTITY_TYPES_COLUMN}, ${LOWEST_COLUMN} AS ${MATCHED_COLUMN}`,
  searchBranches: { param: 'targets', allowlist: 'search', value: ORDERED_BRANCH, text: UNORDERED_BRANCH },
  paramsSchema: z
    .strictObject({ text: typeaheadTextSchema, targets: targetsSchema })
    .refine((params) => prefixUpperBoundOf(params.text) !== undefined)
    .transform((params) => ({ ...params, upper: prefixUpperBoundOf(params.text) })),
  scope: 'user',
  paged: true,
  sort: PREFIX_SORT,
  entityParams: [],
  relationshipParams: [],
  usedProperties: (params) => targetsOf(params),
  indexNeeds: (params) => targetsOf(params).map((target) => ({ entityType: target.entityType, property: target.property, accepts: 'any' as const })),
  readsNothing: (params) => targetsOf(params).length === 0,
  positionValues: ['value'],
  nextPosition: afterValueOfLastRow,
  positionFits: (position) => typeof position['after'] === 'string' && typeof position['value'] === 'string',
  heldOf: prefixHitsOf,
  refsOf: () => [],
  normalize: normalizeSearch,
};

/**
 * What a prefix page adds to the count of hits held. An entity matched through two properties can come on two pages, and a row has nothing to tell a repeat from a new entity, so the total is never the sum of
 * the pages: it is the larger of the total so far and the distinct entities of this page (those no other group of the answer shows, and the records with no usable stable ID), which no repeat can push past the
 * true number of matches.
 */
function prefixHitsOf(items: readonly Item[], notHeld: readonly EntityKeyRef[] = [], prior = 0): number {
  const shown = new Set(notHeld.map((ref) => `${ref.entityType}\u0000${ref.stableId}`));
  const keys = new Set<string>();
  let unreferenced = 0;
  for (const item of items) {
    if (!isNormalized(item)) continue;
    for (const node of item.nodes) keys.add(`${node.ref.entityType}\u0000${node.ref.stableId}`);
    unreferenced += item.unreferenced.length;
  }
  const distinct = [...keys].filter((key) => !shown.has(key)).length + unreferenced;
  return Math.max(0, distinct - prior);
}

/** The position of the page after this one: the element ID and the matched value of the last row shown, held as opaque keyset values. */
function afterValueOfLastRow(rows: readonly Row[], limit: number): CursorPosition | undefined {
  const after = afterLastRow('n')(rows, limit);
  const value: unknown = rows[Math.min(rows.length, limit) - 1]?.[MATCHED_COLUMN];
  return after === undefined || typeof value !== 'string' ? undefined : { ...after, value };
}
