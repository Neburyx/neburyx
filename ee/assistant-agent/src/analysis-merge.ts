import type { ToolResult } from '@neburyx-kit/contracts';

type Usable = Extract<ToolResult, { status: 'ok' | 'partial' }>;
type Omitted = Extract<ToolResult, { status: 'partial' }>['omitted'][number];
type Citation = Usable['citations'][number];

/** The code of a run that was not started because the step's time was spent. */
export const NOT_STARTED_CODE = 'deadline';

/** The key the tool's own coverage citation carries, which a host remaps to one key of the turn's namespace. */
export const SHARED_COVERAGE_KEY = 'shared_identifiers.input';

/** The same text for the same value, whatever the order of its properties. */
const stableText = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableText).join(',')}]`;
  if (typeof value === 'object' && value !== null) return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, item]) => `${JSON.stringify(name)}:${stableText(item)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

const isUsable = (result: ToolResult): result is Usable => result.status === 'ok' || result.status === 'partial';
const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
const basisOf = (group: unknown): unknown => (typeof group === 'object' && group !== null && 'basis' in group ? group.basis : undefined);
const isNodeGroup = (group: unknown): boolean => basisOf(group) === 'node';

/** Whether a run finished the node groups, which the algorithm lists before any value group: a complete run did, and a stopped one did only when it already holds a value group. */
const finishedNodes = (run: Usable): boolean => run.status === 'ok' || listOf(run.output.groups).some((group) => basisOf(group) === 'value');

/**
 * One result from the runs of one tool over one projection, one run for each key of identifier values and none for a key whose turn did not come: a failed run makes the result failed; runs that all refused make it refused with the first code;
 * any other stop (a partial run, a refused run, a run not started) makes it partial, each run's omitted and skipped entries kept as that run gave them and never added, a refused run adding its code and each run not started the code `deadline`.
 * The groups of every run are listed, the groups of nodes once, from the first run that finished them (the first that gave any when none did), and the citations are listed once, with one coverage citation whenever the runs gave a coverage.
 */
export function mergeRuns(runs: readonly ToolResult[], notStarted: number, valueKeyConfigured: boolean): ToolResult {
  const failed = runs.find((run) => run.status === 'failed');
  if (failed !== undefined) return failed;
  const usable = runs.filter(isUsable);
  const [first] = usable;
  if (first === undefined) return runs[0] ?? { status: 'failed', code: 'no-run' };
  const source = usable.find(finishedNodes) ?? first;
  const groups = [...listOf(source.output.groups).filter(isNodeGroup), ...usable.flatMap((run) => listOf(run.output.groups).filter((group) => !isNodeGroup(group)))];
  const seen = new Set<string>();
  const citations: Citation[] = [];
  for (const citation of usable.flatMap((run) => run.citations)) {
    const key = stableText(citation);
    if (seen.has(key)) continue;
    seen.add(key);
    citations.push(citation);
  }
  const coverage = usable.find((run) => run.coverage !== undefined)?.coverage;
  if (coverage !== undefined && !citations.some((citation) => citation.kind === 'coverage')) citations.push({ kind: 'coverage', key: SHARED_COVERAGE_KEY });
  const omitted: Omitted[] = [
    ...runs.flatMap((run) => (run.status === 'partial' ? run.omitted : run.status === 'refused' ? [{ code: run.code }] : [])),
    ...Array.from({ length: notStarted }, () => ({ code: NOT_STARTED_CODE })),
  ];
  const output = { groups, skipped: usable.flatMap((run) => listOf(run.output.skipped)), valueKeyConfigured };
  const parts = { output, citations, ...(coverage === undefined ? {} : { coverage }) };
  return omitted.length === 0 ? { status: 'ok', ...parts } : { status: 'partial', ...parts, omitted };
}
