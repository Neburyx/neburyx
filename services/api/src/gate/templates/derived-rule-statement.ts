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

/** What every end and middle entity of a chain must meet: it may be seen, the other end is not the first, and no middle entity is on the rule's stop-list. */
function conditionOf(rule: Rule, allowlist: SourceAllowlist): string {
  const shown = [...middleTypesOf(rule).map((_type, index) => `m${index + 1}`), 'b'].flatMap((node) => visibleNode(node, allowlist));
  const stops = rule.stopListProperty === undefined ? [] : middleTypesOf(rule).map((_type, index) => `coalesce(${predicateRead(`m${index + 1}.${quoteName(rule.stopListProperty ?? '')}`)}, false) <> true`);
  return ['b <> a', ...shown, ...stops].join(' AND ');
}

/**
 * The statement of a rule run from one node: the anchor (the first node by element ID with the stable ID, as the entity read finds it), then at most `$limit + 1` distinct other ends reached by the
 * rule's chain, each hop in either direction, then for each end the first chain that supports it as one path. The first `CALL` is lazy, so the read stops once it has the ends it needs and the
 * degree of a shared middle entity does not matter; the second is bounded by its `LIMIT 1`. A middle entity whose stop-list property is true is not followed.
 */
export function derivedRuleStatementOf(allowlist: SourceAllowlist, rule: Rule): string {
  const label = allowlist.entityLabels.get(rule.from);
  const stableId = allowlist.stableIds.get(rule.from);
  if (label === undefined || stableId === undefined) throw new AppError('INVALID_REQUEST');
  const condition = conditionOf(rule, allowlist);
  return [
    `MATCH (a:${quoteName(label)}) USING INDEX SEEK a:${quoteName(label)}(${quoteName(stableId)}) WHERE a.${quoteName(stableId)} IN [$stableId, $stableInteger]${andVisible('a', allowlist)} WITH a ORDER BY elementId(a) LIMIT 1`,
    `CALL { WITH a MATCH ${chainOf(rule, allowlist, false)} WHERE ${condition} RETURN DISTINCT b LIMIT $limit + 1 }`,
    `CALL { WITH a, b MATCH ${chainOf(rule, allowlist, true)} WHERE ${condition} RETURN p LIMIT 1 }`,
    'RETURN p',
  ].join('\n');
}

/**
 * The statement of the supports of one derived relationship: both ends are found by their stable IDs (the first node by element ID, as the entity read finds it), then at most `$limit + 1` distinct tuples of middle
 * entities of the rule's chain between them, and for each tuple the first chain as one path. Parallel relationships between the same middle entities are one tuple, so they cannot use the bound. The end references are the
 * parameter `$ends`, a list of two (the rule's `from`, then its `to`); the first `CALL` is lazy and the second is bounded by its `LIMIT 1`.
 */
export function derivedSupportStatementOf(allowlist: SourceAllowlist, rule: Rule): string {
  const [fromLabel, toLabel] = [allowlist.entityLabels.get(rule.from), allowlist.entityLabels.get(rule.to)];
  const [fromId, toId] = [allowlist.stableIds.get(rule.from), allowlist.stableIds.get(rule.to)];
  if (fromLabel === undefined || toLabel === undefined || fromId === undefined || toId === undefined) throw new AppError('INVALID_REQUEST');
  const middles = middleTypesOf(rule).map((_type, index) => `m${index + 1}`);
  const condition = conditionOf(rule, allowlist);
  const bound = ['a', 'b', ...middles].join(', ');
  return [
    `MATCH (a:${quoteName(fromLabel)}) USING INDEX SEEK a:${quoteName(fromLabel)}(${quoteName(fromId)}) WHERE a.${quoteName(fromId)} IN [$ends[0].stableId, $ends[0].stableInteger]${andVisible('a', allowlist)} WITH a ORDER BY elementId(a) LIMIT 1`,
    `MATCH (b:${quoteName(toLabel)}) USING INDEX SEEK b:${quoteName(toLabel)}(${quoteName(toId)}) WHERE b.${quoteName(toId)} IN [$ends[1].stableId, $ends[1].stableInteger]${andVisible('b', allowlist)} WITH a, b ORDER BY elementId(b) LIMIT 1`,
    `CALL { WITH a, b MATCH ${chainOf(rule, allowlist, false)} WHERE ${condition} RETURN DISTINCT ${middles.join(', ')} LIMIT $limit + 1 }`,
    `CALL { WITH ${bound} MATCH ${chainOf(rule, allowlist, true)} RETURN p LIMIT 1 }`,
    'RETURN p',
  ].join('\n');
}
