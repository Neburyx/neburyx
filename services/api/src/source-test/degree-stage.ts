import type { DegreeChecks, DegreeType } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import { DEFAULT_BUDGETS } from '../gate/budgets.js';
import { DEGREE_PROBE_ID, degreeProbeItemSchema } from '../gate/templates/degree-probe.js';
import { isUnreadable } from '../gate/templates/unreadable.js';
import type { Clock, GateLogger } from '../gate/types.js';
import type { SourceModel } from '../mapping/model.js';
import type { CheckRun } from './check.js';
import { judgePlan } from './degree-judge.js';
import { stageTime, type SeenBy } from './stage-window.js';

const SEVERITY: Readonly<Record<DegreeType['result'], number>> = { cheap: 0, 'could-not-tell': 1, 'not-cheap': 2 };

const COULD_NOT_CHECK = (entityType: string, why: string): string => `Degree counts could not be checked for ${entityType}: ${why}`;

/** The one sentence a type that is not `cheap` adds to the warnings. */
function degreeWarningOf(entry: DegreeType): string | undefined {
  switch (entry.basis) {
    case 'degree-operator':
      return undefined;
    case 'expand':
      return `Degree counts are estimated for ${entry.entityType}: no cheap per-type degree index`;
    case 'unrecognized-plan':
    case 'no-plan':
      return COULD_NOT_CHECK(entry.entityType, "the server's plan was not one this check recognizes");
    case 'unreadable':
      return COULD_NOT_CHECK(entry.entityType, "the server's answer could not be read");
    case 'timeout':
      return COULD_NOT_CHECK(entry.entityType, 'the server did not answer in time');
    case 'refused':
      return COULD_NOT_CHECK(entry.entityType, 'the login may not profile');
    case 'skipped':
      return COULD_NOT_CHECK(entry.entityType, 'not checked in time');
  }
}

/**
 * The stage starts a probe only while less than this long has passed since it began, so it ends at most one gate deadline after that. Where roles see
 * different pairs, the time of a probe of a pair one of them does not see is not counted for the others, so the stage can last that long for each.
 */
export const DEGREE_START_WINDOW_MS = DEFAULT_BUDGETS.requestTimeoutMs;

export const NOT_RUN_DEGREES: DegreeChecks = { status: 'not-run', foundOn: null, types: [], warnings: [] };

/** The (entity type, relationship type) pairs of a source in the order of its mapping: each end of each relationship row, once. */
export function degreePairs(source: SourceModel): { readonly entityType: string; readonly relationshipType: string }[] {
  const pairs: { entityType: string; relationshipType: string }[] = [];
  const seen = new Set<string>();
  for (const relationship of source.relationships) {
    for (const entityType of [relationship.from, relationship.to]) {
      const key = JSON.stringify([entityType, relationship.type]);
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ entityType, relationshipType: relationship.type });
    }
  }
  return pairs;
}

export interface DegreeStageDeps {
  readonly clock: Clock;
  readonly logger?: GateLogger | undefined;
  /** The source as each role with a rule sees it; absent or empty where nothing is hidden. */
  readonly roleViews?: readonly SourceModel[];
}

type Verdict = Pick<DegreeType, 'result' | 'basis'>;

const COULD_NOT_TELL = (basis: 'timeout' | 'refused' | 'skipped' | 'unreadable'): Verdict => ({ result: 'could-not-tell', basis });

const isRefused = (error: unknown): boolean => error instanceof AppError && error.code === 'SOURCE_UNAVAILABLE' && error.reason === 'refused';
/** The probe is one row; the gate refuses an answer with more as cut, which is an answer the stage cannot read. */
const isCut = (error: unknown): boolean => error instanceof AppError && error.code === 'INTERNAL_ERROR' && error.reason === 'read-cut';

function logUnreadable(deps: DegreeStageDeps, sourceId: string, columnTypes: readonly Record<string, string>[]): Verdict {
  // the type of each column, never a value
  deps.logger?.warn({ event: 'source.degree_unreadable', sourceId, columnTypes }, 'source degree probe answer could not be read');
  return COULD_NOT_TELL('unreadable');
}

/**
 * One probe. A refusal, a timeout and an answer the template cannot read are results of their own; anything else says nothing about the source and is rethrown.
 */
async function probe(source: SourceModel, run: CheckRun, traceId: string, pair: { entityType: string; relationshipType: string }, deps: DegreeStageDeps): Promise<Verdict> {
  let page;
  try {
    page = await run({ traceId, sourceId: source.id, templateId: DEGREE_PROBE_ID, params: pair, limit: 1 });
  } catch (error) {
    if (isRefused(error)) return COULD_NOT_TELL('refused');
    if (isCut(error)) return logUnreadable(deps, source.id, []);
    if (error instanceof AppError && error.code === 'QUERY_TIMEOUT') return COULD_NOT_TELL('timeout');
    throw error;
  }
  const [item] = page.items;
  const parsed = degreeProbeItemSchema.safeParse(item);
  if (page.items.length !== 1 || item === undefined || !parsed.success) return logUnreadable(deps, source.id, item !== undefined && isUnreadable(item) ? [item.unreadable] : []);
  return judgePlan(parsed.data.operators);
}

type Pair = ReturnType<typeof degreePairs>[number];

const keyOf = ({ entityType, relationshipType }: Pair): string => JSON.stringify([entityType, relationshipType]);

/**
 * One entry for each entity type, or, with `apart`, one for each verdict an entity type got, so that what is said of a type can be worked out again from a part
 * of its relationship types. The worst pair gives the result and, among equals, the first in mapping order gives the basis.
 */
function degreeEntriesOf(found: readonly (Pair & Verdict)[], apart: boolean): DegreeType[] {
  const entries = new Map<string, DegreeType>();
  for (const { entityType, relationshipType, result, basis } of found) {
    const key = JSON.stringify(apart ? [entityType, result, basis] : [entityType]);
    const known = entries.get(key);
    if (known === undefined) entries.set(key, { entityType, result, basis, relationshipTypes: [relationshipType] });
    else {
      const worse = SEVERITY[result] > SEVERITY[known.result];
      entries.set(key, { ...known, ...(worse ? { result, basis } : {}), relationshipTypes: [...known.relationshipTypes, relationshipType] });
    }
  }
  return [...entries.values()];
}

function degreeChecksOf(types: DegreeType[], foundOn: string | null): DegreeChecks {
  if (types.length === 0) return NOT_RUN_DEGREES;
  const warnings = types.flatMap((entry) => degreeWarningOf(entry) ?? []);
  return { status: warnings.length === 0 ? 'pass' : 'warn', foundOn, types, warnings };
}

/** What the probes found about the relationships of a source as it is seen: an entry for each of its entity types that has one, made of those relationships only. */
export function degreesSeenIn(checks: DegreeChecks, seen: SourceModel): DegreeChecks {
  if (checks.status === 'not-run') return checks;
  const found = degreePairs(seen).flatMap((pair) => {
    const entry = checks.types.find((each) => each.entityType === pair.entityType && each.relationshipTypes.includes(pair.relationshipType));
    return entry === undefined ? [] : [{ ...pair, result: entry.result, basis: entry.basis }];
  });
  return degreeChecksOf(degreeEntriesOf(found, false), checks.foundOn);
}

/**
 * Asks the server, for each entity type that has a mapped relationship, how it answers a count of neighbors, with the degree probe: one read after another.
 * A refusal ends the stage; a probe is started only while the stage is within its window. A pair that some role does not see is asked after all the others,
 * and its refusal ends nothing, so that it cannot change what is found about the rest.
 */
export async function checkDegrees(source: SourceModel, run: CheckRun, traceId: string, foundOn: string, deps: DegreeStageDeps): Promise<DegreeChecks> {
  const time = stageTime(deps.clock);
  const views = deps.roleViews ?? [];
  const seenByEvery = views.map((view) => new Set(degreePairs(view).map(keyOf)));
  const seenBy = (pair: Pair): SeenBy => seenByEvery.map((seen) => seen.has(keyOf(pair)));
  const sharedByAll = (pair: Pair): boolean => seenBy(pair).every(Boolean);
  const pairs = degreePairs(source);
  const verdicts = new Map<string, Verdict>();
  let refused = false;
  for (const pair of [...pairs.filter(sharedByAll), ...pairs.filter((pair) => !sharedByAll(pair))]) {
    let verdict: Verdict;
    if (refused) verdict = COULD_NOT_TELL('refused');
    else if (time.spentFor(seenBy(pair)) >= DEGREE_START_WINDOW_MS) verdict = COULD_NOT_TELL('skipped');
    else {
      verdict = await time.timed(seenBy(pair), () => probe(source, run, traceId, pair, deps));
      refused = verdict.basis === 'refused' && sharedByAll(pair);
    }
    verdicts.set(keyOf(pair), verdict);
  }
  const found = pairs.flatMap((pair) => {
    const verdict = verdicts.get(keyOf(pair));
    return verdict === undefined ? [] : [{ ...pair, ...verdict }];
  });
  return degreeChecksOf(degreeEntriesOf(found, views.length > 0), foundOn);
}
