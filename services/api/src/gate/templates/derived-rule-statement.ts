import { AppError } from '../../errors.js';
import { predicateRead } from './predicate-read.js';
import { andVisible, quoteName, visibleNode } from '../render.js';
import type { SourceAllowlist } from '../types.js';

type Rule = NonNullable<SourceAllowlist['derivedRules']>[number];

/** The rule of the mapping a request names, for an entity of the rule's `from` type; anything else is not a request this gate writes a statement for. */
export function ruleOf(allowlist: SourceAllowlist, ruleId: unknown, entityType: unknown): Rule {
  const rule = typeof ruleId === 'string' ? allowlist.derivedRules?.find((candidate) => candidate.id === ruleId) : undefined;
  if (rule === undefined || rule.from !== entityType) throw new AppError('INVALID_REQUEST');
  return rule;
}

/** The entity types of the middle of the rule's chain, in order: every other entry of `via`, starting with the second. */
export const middleTypesOf = (rule: Rule): readonly string[] => rule.via.filter((_entry, index) => index % 2 === 1);

function chainOf(rule: Rule, allowlist: SourceAllowlist, path: boolean): string {
  const typeNames = [...middleTypesOf(rule), rule.to];
  const labels = typeNames.map((type) => allowlist.entityLabels.get(type));
  if (labels.some((label) => label === undefined) || rule.via.length !== 2 * typeNames.length - 1) throw new AppError('INVALID_REQUEST');
  const hops = typeNames.map((_type, hop) => {
    const relationship = quoteName(rule.via[2 * hop] ?? '');
    const last = hop === typeNames.length - 1;
    const end = last ? 'b' : `m${hop + 1}`;
    return `-[:${relationship}]-(${end}:${quoteName(labels[hop] ?? '')})`;
  });
  const pattern = `(a)${hops.join('')}`;
  return path ? `p = ${pattern}` : pattern;
}

const middlesOf = (rule: Rule): readonly string[] => middleTypesOf(rule).map((_type, index) => `m${index + 1}`);

/** The conditions a chain must meet for anyone: the other end is not the first, and no middle entity is on the rule's stop-list. */
function derivationOf(rule: Rule): readonly string[] {
  const property = rule.stopListProperty;
  return ['b <> a', ...(property === undefined ? [] : middlesOf(rule).map((node) => `coalesce(${predicateRead(`${node}.${quoteName(property)}`)}, false) <> true`))];
}

/** What every end and middle entity of a chain must meet: the rule's own conditions, and each may be seen. */
function conditionOf(rule: Rule, allowlist: SourceAllowlist): string {
  const [ends, ...stops] = derivationOf(rule);
  return [ends, ...[...middlesOf(rule), 'b'].flatMap((node) => visibleNode(node, allowlist)), ...stops].join(' AND ');
}

/**
 * For a person something is hidden from, a pair of ends stands only when every support of it can be seen, so the supports are read **without** the hidden labels: the distinct tuples of middle entities between `a`
 * and `b`, at most `$limit + 1`, each with one path. The pair goes when there are more than the limit (the rest is not looked at, so it cannot be called visible) or when a path passes a node with a hidden label;
 * narrowing the tuples instead would show the pair from what is left. The paths that answer are the ones judged here, so no support reaches the answer from another read than the check. A path stands for its
 * tuple: its nodes are the tuple, and its relationship types are those of a rule the person holds. A tuple whose path is gone by the time it is read was never judged, so the pair goes then too.
 */
function judgedSupportsOf(rule: Rule, allowlist: SourceAllowlist, hidden: NonNullable<SourceAllowlist['hidden']>, kept: string): readonly string[] {
  const middles = middlesOf(rule);
  const labelled = hidden.labels.map((label) => `n:${quoteName(label)}`).join(' OR ');
  const tuples = `CALL { WITH a, b MATCH ${chainOf(rule, allowlist, false)} WHERE ${derivationOf(rule).join(' AND ')} RETURN DISTINCT ${middles.join(', ')} LIMIT $limit + 1 }`;
  const path = `CALL { WITH ${['a', 'b', ...middles].join(', ')} OPTIONAL MATCH ${chainOf(rule, allowlist, true)} RETURN p LIMIT 1 }`;
  return [`CALL { WITH a, b ${tuples} ${path} RETURN count(*) AS tuples, collect(p) AS paths }`, `WITH paths WHERE tuples <= $limit AND size(paths) = tuples AND none(p IN paths WHERE any(n IN nodes(p) WHERE ${labelled === '' ? 'false' : labelled}))${kept}`];
}

/**
 * A reference names an end by its stable ID, and the read of the supports takes the first node by element ID that holds it. Where two nodes that can be seen hold one ID, the run takes only that one, so it never
 * lists from the other a pair the read would refuse.
 */
function chosenEndOf(rule: Rule, allowlist: SourceAllowlist): readonly string[] {
  const label = allowlist.entityLabels.get(rule.to);
  const stableId = allowlist.stableIds.get(rule.to);
  if (label === undefined || stableId === undefined) throw new AppError('INVALID_REQUEST');
  const text = `toStringOrNull(b.${quoteName(stableId)})`;
  const integer = `CASE WHEN toStringOrNull(toIntegerOrNull(${text})) = ${text} THEN toIntegerOrNull(${text}) END`;
  return [
    `CALL { WITH b MATCH (c:${quoteName(label)}) USING INDEX SEEK c:${quoteName(label)}(${quoteName(stableId)}) WHERE c.${quoteName(stableId)} IN [${text}, ${integer}]${andVisible('c', allowlist)} RETURN c ORDER BY elementId(c) LIMIT 1 }`,
    'WITH a, b, c WHERE c = b',
  ];
}

/**
 * The statement of a rule run from one node: the anchor (the first node by element ID with the stable ID, as the entity read finds it), then at most `$limit + 1` distinct other ends reached by the
 * rule's chain, each hop in either direction, then for each end the first chain that supports it as one path. The first `CALL` is lazy, so the read stops once it has the ends it needs and the
 * degree of a shared middle entity does not matter; the second is bounded by its `LIMIT 1`. A middle entity whose stop-list property is true is not followed. For a person something is hidden from, an end
 * takes one of those places only once its supports are judged (`judgedSupportsOf`), so no limit comes before that: a limit there would let an end left out push another off the list.
 */
export function derivedRuleStatementOf(allowlist: SourceAllowlist, rule: Rule): string {
  const label = allowlist.entityLabels.get(rule.from);
  const stableId = allowlist.stableIds.get(rule.from);
  if (label === undefined || stableId === undefined) throw new AppError('INVALID_REQUEST');
  const condition = conditionOf(rule, allowlist);
  const others = `CALL { WITH a MATCH ${chainOf(rule, allowlist, false)} WHERE ${condition} RETURN DISTINCT b`;
  const { hidden } = allowlist;
  const paths =
    hidden === undefined
      ? [`${others} LIMIT $limit + 1 }`, `CALL { WITH a, b MATCH ${chainOf(rule, allowlist, true)} WHERE ${condition} RETURN p LIMIT 1 }`]
      : [`CALL { WITH a ${others} }`, ...chosenEndOf(rule, allowlist), ...judgedSupportsOf(rule, allowlist, hidden, ' AND size(paths) > 0'), 'RETURN head(paths) AS p LIMIT $limit + 1 }'];
  return [`MATCH (a:${quoteName(label)}) USING INDEX SEEK a:${quoteName(label)}(${quoteName(stableId)}) WHERE a.${quoteName(stableId)} IN [$stableId, $stableInteger]${andVisible('a', allowlist)} WITH a ORDER BY elementId(a) LIMIT 1`, ...paths, 'RETURN p'].join('\n');
}

/**
 * The statement of the supports of one derived relationship: both ends are found by their stable IDs (the first node by element ID, as the entity read finds it), then at most `$limit + 1` distinct tuples of middle
 * entities of the rule's chain between them, and for each tuple the first chain as one path. Parallel relationships between the same middle entities are one tuple, so they cannot use the bound. The end references are the
 * parameter `$ends`, a list of two (the rule's `from`, then its `to`); the first `CALL` is lazy and the second is bounded by its `LIMIT 1`. For a person something is hidden from, the answer is the judged supports
 * of the pair (`judgedSupportsOf`) or nothing.
 */
export function derivedSupportStatementOf(allowlist: SourceAllowlist, rule: Rule): string {
  const [fromLabel, toLabel] = [allowlist.entityLabels.get(rule.from), allowlist.entityLabels.get(rule.to)];
  const [fromId, toId] = [allowlist.stableIds.get(rule.from), allowlist.stableIds.get(rule.to)];
  if (fromLabel === undefined || toLabel === undefined || fromId === undefined || toId === undefined) throw new AppError('INVALID_REQUEST');
  const middles = middlesOf(rule);
  const condition = conditionOf(rule, allowlist);
  const bound = ['a', 'b', ...middles].join(', ');
  const { hidden } = allowlist;
  const paths =
    hidden === undefined
      ? [`CALL { WITH a, b MATCH ${chainOf(rule, allowlist, false)} WHERE ${condition} RETURN DISTINCT ${middles.join(', ')} LIMIT $limit + 1 }`, `CALL { WITH ${bound} MATCH ${chainOf(rule, allowlist, true)} RETURN p LIMIT 1 }`]
      : [...judgedSupportsOf(rule, allowlist, hidden, ''), 'UNWIND paths AS p'];
  return [
    `MATCH (a:${quoteName(fromLabel)}) USING INDEX SEEK a:${quoteName(fromLabel)}(${quoteName(fromId)}) WHERE a.${quoteName(fromId)} IN [$ends[0].stableId, $ends[0].stableInteger]${andVisible('a', allowlist)} WITH a ORDER BY elementId(a) LIMIT 1`,
    `MATCH (b:${quoteName(toLabel)}) USING INDEX SEEK b:${quoteName(toLabel)}(${quoteName(toId)}) WHERE b.${quoteName(toId)} IN [$ends[1].stableId, $ends[1].stableInteger]${andVisible('b', allowlist)} WITH a, b ORDER BY elementId(b) LIMIT 1`,
    ...paths,
    'RETURN p',
  ].join('\n');
}
