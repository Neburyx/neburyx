/**
 * What the tests of a statement's plan read from it. A scan is an operator that reads a whole label, relationship type, index or store, and Neo4j names each of them with "Scan"
 * (`NodeByLabelScan`, `SubtractionNodeByLabelsScan`, `AllNodesScan`, `NodeIndexContainsScan`, `DirectedRelationshipTypeScan` and the rest), so no list of their names is kept.
 */
export const isScan = (operator: string): boolean => operator.includes('Scan');

export const isSeek = (operator: string): boolean => operator.includes('IndexSeek');

/** The names of the operators of a plan or a profile, without the database suffix. Anything that is neither is an error, so a missing plan never reads as a plan with no scan. */
export function operatorNamesOf(plan: unknown): string[] {
  if (typeof plan !== 'object' || plan === null || !('operatorType' in plan) || !('children' in plan) || !Array.isArray(plan.children)) throw new Error('the server returned no plan');
  return [String(plan.operatorType).replace(/@.*$/, ''), ...plan.children.flatMap(operatorNamesOf)];
}
