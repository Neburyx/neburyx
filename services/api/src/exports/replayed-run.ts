import { savedPatternRunResponseSchema, type ElementRef, type PatternHop, type SavedPatternRunResponse, type StoredElements } from '@neburyx/contracts';
import { namedElementsOf } from './held-references.js';

type OkRun = Extract<SavedPatternRunResponse, { status: 'ok' }>;

function refsOfMatches(run: OkRun): readonly ElementRef[] {
  if ('matchIds' in run) return [...run.matchIds, ...(run.links ?? []).flatMap((link) => [link.match, ...(link.through === undefined ? [] : [link.through])])];
  const ends = (hop: PatternHop) => [hop.from, hop.to];
  return run.matches.flatMap((entry) => [entry.match, ...entry.through, ...entry.relationships.flatMap(ends)].filter((ref) => ref !== null));
}

/**
 * The elements a stored answer of a run names, or undefined for one that states a figure over elements it does not list: more matches than it holds, an aggregate's members, rows left out, or the estimate of a heavy
 * stop. Where the person's access hides a type, such a figure cannot be checked against what they see now, so the answer is not replayed; neither is one that is not of a shape a run answers.
 */
export function elementsOfStoredRun(response: unknown): StoredElements | undefined {
  const parsed = savedPatternRunResponseSchema.safeParse(response);
  if (!parsed.success) return undefined;
  const run = parsed.data;
  if (run.status === 'unavailable') return { entities: [], relationships: [] };
  if (run.status === 'heavy' || run.warnings.length > 0 || run.edges.some((edge) => edge.memberCount?.value !== undefined)) return undefined;
  const listed = 'matchIds' in run ? run.matchIds : run.matches;
  if (run.count.value !== undefined && run.count.value !== listed.length) return undefined;
  const named = namedElementsOf(run.nodes, run.edges, { supports: true });
  const skipped = run.notices.flatMap((notice) => (notice.code === 'supernodesSkipped' ? notice.entities : []));
  return { entities: [...named.entities, ...refsOfMatches(run), ...skipped], relationships: named.relationships };
}
