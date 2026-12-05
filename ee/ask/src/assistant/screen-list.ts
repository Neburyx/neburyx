import { entityViewKey, MAX_READ_REFS, type ElementRef, type GraphNode, type ScreeningRoles, type WatchlistInfo, type WatchlistMatch, type WatchlistsCapability } from '@neburyx/contracts';
import { recordStepCounts, stepReferences, type HostTool, type ResolvedReference } from '@neburyx/ee-assistant-agent';
import { z } from 'zod';
import type { AssembledText } from '../case-summary/assemble.js';

type ElementKey = NonNullable<ReturnType<AssembledText['keys']['get']>>;

export const SCREEN_LIST_TOOL = 'screen_list';
/** The one sentence the model reads of a screening: it says that screening ran and where to read the results, and nothing of them. */
export const SCREEN_LIST_SENTENCE = 'Screening ran against the operator\'s lists. The investigator reads the results in Screening.';
/** Most terms of one kind compared for one element; the library's own limit of a query. */
const MAX_TERMS_PER_KIND = 10;
/** The longest value compared, as the library's lists are limited. */
const MAX_TERM_LENGTH = 256;

/** Why an element was not screened at all. `unavailable` is one reason for an element that is gone, denied or unreadable: telling them apart would make a masked element an oracle. */
type SkipReason = 'unavailable' | 'masked' | 'no-roles' | 'nothing-to-compare' | 'no-list-for-kind';
/** What was not compared of an element that was screened in part. */
type NotComparedReason = 'masked' | 'empty-or-too-long' | 'past-the-first-ten' | 'no-list-for-kind' | 'budget-spent' | 'names-not-mapped' | 'identifiers-not-mapped';

interface ElementMatch extends Omit<WatchlistMatch, 'term'> {
  /** The term that matched, by the mapped property it came from and its kind; never its value. */
  readonly term: { readonly kind: 'name' | 'identifier'; readonly property: string; readonly identifierKind?: string };
}

interface ScreenedElement {
  /** The element's key, as the person's view names it. */
  readonly key: string;
  readonly entityType?: string;
  readonly state: 'screened' | 'partly-screened' | 'skipped' | 'not-reached';
  readonly skipReason?: SkipReason;
  readonly notCompared: readonly { readonly reason: NotComparedReason; readonly count: number }[];
  /** The matches kept, in the library's order. */
  readonly matches: readonly ElementMatch[];
  /** How many matches the element has in all: the matches kept and those not shown because the run's cap was reached. */
  readonly matchedCount: number;
}

interface Label {
  readonly quality: 'exact' | 'lowerBound';
  readonly value: number;
  readonly scope: string;
}

/** The size and coverage of a finished screening, for the investigator's side only: never sent to the model. */
interface ScreeningCoverage {
  readonly screened: Label;
  readonly partlyScreened: Label;
  /** Elements with at least one match, whether or not the match is shown. */
  readonly matched: Label;
  readonly skipped: Label;
  readonly skippedByReason: Readonly<Partial<Record<SkipReason, Label>>>;
  readonly notReached: Label;
  /** Matches found in all and the part of them kept; the rest was not shown. */
  readonly matches: Label;
  readonly matchCap: number;
  readonly matchesNotShown: Label;
  readonly comparisons: { readonly spent: number; readonly budget: number };
  /** False when the comparisons budget or the turn's time stopped the run. */
  readonly complete: boolean;
  /** The list being scanned when the comparisons budget stopped the run. */
  readonly stoppedIn?: string;
}

/** One finished screening, as the screening store keeps it: element keys, reasons and matches, no value of a list entry or of an element. */
export interface ScreeningRun {
  readonly lists: readonly Pick<WatchlistInfo, 'listId' | 'version' | 'provenance' | 'sha256' | 'loadedAt' | 'entryCount'>[];
  readonly elements: readonly ScreenedElement[];
  readonly coverage: ScreeningCoverage;
}

export interface ScreenListOptions {
  readonly watchlists: WatchlistsCapability;
  /** The roles the mapping declares for the source, by entity type. */
  readonly roles: ReadonlyMap<string, ScreeningRoles>;
  /** Keeps a finished screening, held back from the person until its step is recorded, and returns its opaque ID. */
  readonly record: (run: ScreeningRun) => string;
  /** Tells that the step of a screening was recorded (the screening may be shown) or was not (it is forgotten). */
  readonly settle: (screeningId: string, recorded: boolean) => void;
  /** The turn's signal: no element starts once it is aborted. */
  readonly signal: AbortSignal;
  /** Matcher calls one screening may make across its elements. */
  readonly comparisons: number;
  /** Matches one screening keeps. */
  readonly matchCap: number;
  /** The entities of the latest result the model read, by the key the model was given for each (`n1`), so that a key it names is the element it was shown. */
  readonly tokens?: () => ReadonlyMap<string, ElementKey>;
}

const schema = z.strictObject({ elements: z.array(z.string().min(1).max(1024)).min(1).max(MAX_READ_REFS) });

const DESCRIPTOR = {
  name: SCREEN_LIST_TOOL,
  version: '1.0.1',
  kind: 'screening',
  costClass: 'medium',
  inputSchema: { type: 'object', properties: { elements: { type: 'array', minItems: 1, maxItems: MAX_READ_REFS, items: { type: 'string', minLength: 1, maxLength: 1024 } } }, required: ['elements'], additionalProperties: false },
  outputSchema: { type: 'object', properties: { message: { type: 'string' }, screeningId: { type: 'string' } }, required: ['message', 'screeningId'], additionalProperties: false },
} as const;

const DESCRIPTION = 'Screens entities of the view against the operator\'s lists: name them by their keys in the result you read, such as n1, n2 (entities only, not relationships). It returns only that screening ran and an ID; the investigator reads the results in Screening.';

interface Term {
  readonly kind: 'name' | 'identifier';
  readonly property: string;
  readonly identifierKind?: string;
  readonly value: string;
}

const textOf = (value: unknown): string | undefined => (typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'bigint' ? String(value) : undefined);

type Counts = Map<NotComparedReason, number>;
const bump = (counts: Counts, reason: NotComparedReason): void => void counts.set(reason, (counts.get(reason) ?? 0) + 1);

interface Plan {
  readonly terms: readonly Term[];
  readonly counts: Counts;
  /** Whether the mapping gave this entity type a property to screen. */
  readonly mapped: boolean;
}

/** The terms an element offers: the mapped properties' values the gate returned unmasked, at most ten of a kind, none longer than the library takes, and no identifier of a kind no list carries. */
function planOf(node: GraphNode, roles: ScreeningRoles | undefined, kinds: ReadonlySet<string>): Plan {
  const counts: Counts = new Map();
  if (roles === undefined) return { terms: [], counts, mapped: false };
  const byKey = new Map(node.properties.map((property) => [property.key, property] as const));
  const names: Term[] = [];
  const identifiers: Term[] = [];
  const take = (into: Term[], term: Omit<Term, 'value'>, property: GraphNode['properties'][number] | undefined): void => {
    if (property === undefined) return;
    if (property.masked) return void bump(counts, 'masked');
    // a property that holds several values (a list) offers each of them, in the order the gate returned them, so that the cap of ten of a kind applies to them as to any other
    for (const item of Array.isArray(property.value) ? property.value : [property.value]) {
      if (item === undefined || item === null) continue;
      const value = textOf(item);
      if (value === undefined) {
        bump(counts, 'empty-or-too-long');
        continue;
      }
      if (value.trim() === '' || value.length > MAX_TERM_LENGTH) bump(counts, 'empty-or-too-long');
      else if (term.kind === 'identifier' && !kinds.has(term.identifierKind ?? '')) bump(counts, 'no-list-for-kind');
      else if (into.length >= MAX_TERMS_PER_KIND) bump(counts, 'past-the-first-ten');
      else into.push({ ...term, value });
    }
  };
  if (roles.names.length === 0) bump(counts, 'names-not-mapped');
  if (roles.identifiers.length === 0) bump(counts, 'identifiers-not-mapped');
  for (const key of roles.names) take(names, { kind: 'name', property: key }, byKey.get(key));
  for (const identifier of roles.identifiers) take(identifiers, { kind: 'identifier', property: identifier.property, identifierKind: identifier.kind }, byKey.get(identifier.property));
  return { terms: [...names, ...identifiers], counts, mapped: true };
}

const matchSort = (a: ElementMatch, b: ElementMatch): number => b.score - a.score || (a.listId < b.listId ? -1 : a.listId > b.listId ? 1 : 0) || (a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0);

/** What the comparisons budget has left and where it stopped; shared by the elements of one screening. */
interface Spend {
  left: number;
  spent: number;
  stoppedIn?: string;
  /** True when a figure of matches is a lower bound because a call was stopped. */
  matchesLowerBound: boolean;
}

interface Screened {
  readonly element: ScreenedElement;
  /** The matches found, before the run's cap. */
  readonly found: readonly ElementMatch[];
  readonly foundCount: number;
}

/** Screens one element's terms, one call each so that a term the library refuses names itself and the others still run; each call has what is left of the run's budget and the cap as its limit. */
function screenElement(key: string, node: GraphNode, plan: Plan, options: ScreenListOptions, spend: Spend): Screened {
  const counts = new Map(plan.counts);
  const found: ElementMatch[] = [];
  let foundCount = 0;
  let compared = 0;
  for (const term of plan.terms) {
    if (spend.left <= 0 || spend.stoppedIn !== undefined) {
      bump(counts, 'budget-spent');
      continue;
    }
    const outcome = options.watchlists.screen({ ...(term.kind === 'name' ? { names: [term.value] } : { identifiers: [{ kind: term.identifierKind ?? '', value: term.value }] }), limit: options.matchCap, maxComparisons: spend.left });
    if (!outcome.ok) {
      bump(counts, 'empty-or-too-long');
      continue;
    }
    spend.left -= outcome.value.scanned;
    spend.spent += outcome.value.scanned;
    foundCount += outcome.value.matched.value;
    // the matches of a call the budget stopped are kept: they are found, and the figures that count them are labelled a lower bound
    if (!outcome.value.complete) {
      spend.stoppedIn = outcome.value.stoppedIn ?? '';
      spend.matchesLowerBound = true;
      bump(counts, 'budget-spent');
    } else compared += 1;
    for (const match of outcome.value.matches) {
      const { term: _term, ...rest } = match;
      found.push({ ...rest, term: { kind: term.kind, property: term.property, ...(term.identifierKind === undefined ? {} : { identifierKind: term.identifierKind }) } });
    }
  }
  const notCompared = [...counts].map(([reason, count]) => ({ reason, count }));
  const entityType = node.ref.entityType;
  found.sort(matchSort);
  if (compared === 0 && found.length === 0) {
    const budget = (counts.get('budget-spent') ?? 0) > 0;
    return { element: { key, entityType, state: budget ? 'not-reached' : 'skipped', ...(budget ? {} : { skipReason: skipReasonOf(plan, counts) }), notCompared: budget ? notCompared : [], matches: [], matchedCount: 0 }, found: [], foundCount: 0 };
  }
  return { element: { key, entityType, state: notCompared.length === 0 ? 'screened' : 'partly-screened', notCompared, matches: [], matchedCount: foundCount }, found, foundCount };
}

/** Why an element with nothing compared was skipped: masked values first (a masked value must read as masked, never as empty), then the lack of any mapped property, then a kind no list carries. */
function skipReasonOf(plan: Plan, counts: Counts): SkipReason {
  if ((counts.get('masked') ?? 0) > 0) return 'masked';
  if (!plan.mapped) return 'no-roles';
  if ((counts.get('no-list-for-kind') ?? 0) > 0 && (counts.get('empty-or-too-long') ?? 0) === 0) return 'no-list-for-kind';
  return 'nothing-to-compare';
}

const skipped = (key: string, reason: SkipReason, entityType?: string): Screened => ({ element: { key, ...(entityType === undefined ? {} : { entityType }), state: 'skipped', skipReason: reason, notCompared: [], matches: [], matchedCount: 0 }, found: [], foundCount: 0 });
const notReached = (key: string): Screened => ({ element: { key, state: 'not-reached', notCompared: [], matches: [], matchedCount: 0 }, found: [], foundCount: 0 });

function elementOf(key: string, resolved: ResolvedReference | undefined, options: ScreenListOptions, kinds: ReadonlySet<string>, spend: Spend): Screened {
  if (resolved === undefined) return skipped(key, 'unavailable');
  const { node } = resolved;
  if (resolved.kind !== 'entity' || node === undefined) return skipped(key, 'no-roles');
  if (resolved.masked) return skipped(key, 'masked', node.ref.entityType);
  return screenElement(key, node, planOf(node, options.roles.get(node.ref.entityType), kinds), options, spend);
}

const label = (value: number, scope: string, lowerBound = false): Label => ({ quality: lowerBound ? 'lowerBound' : 'exact', value, scope });

/** The matches shown of a screening: up to `cap` in all, in the order of the elements. Applied to the elements a viewer can read, so that what an element they cannot read had never takes room from one they can. */
export function capMatches<T extends { readonly matches: readonly unknown[] }>(elements: readonly T[], cap: number): T[] {
  let room = cap;
  return elements.map((element) => {
    const matches = element.matches.slice(0, Math.max(0, room));
    room -= matches.length;
    return { ...element, matches };
  });
}

/** The elements in the order they were screened, with the matches kept up to the run's cap in that order: an element whose matches were dropped is still a possible match, with how many were not shown. */
function finish(screened: readonly Screened[], options: ScreenListOptions, spend: Spend, complete: boolean): { readonly elements: ScreenedElement[]; readonly coverage: ScreeningCoverage } {
  // each element keeps up to the cap, so that the run's cap can be applied again over the elements a viewer can still read
  const elements = screened.map(({ element, found }) => ({ ...element, matches: found.slice(0, options.matchCap) }));
  const totalFound = elements.reduce((sum, element) => sum + element.matchedCount, 0);
  const kept = capMatches(elements, options.matchCap).reduce((sum, element) => sum + element.matches.length, 0);
  const count = (state: ScreenedElement['state']): number => elements.filter((element) => element.state === state).length;
  const reasons = new Map<SkipReason, number>();
  for (const element of elements) if (element.skipReason !== undefined) reasons.set(element.skipReason, (reasons.get(element.skipReason) ?? 0) + 1);
  const exact = complete && !spend.matchesLowerBound;
  return {
    elements,
    coverage: {
      screened: label(count('screened'), 'elements'),
      partlyScreened: label(count('partly-screened'), 'elements'),
      matched: label(elements.filter((element) => element.matchedCount > 0).length, 'elements', !exact),
      skipped: label(count('skipped'), 'elements'),
      skippedByReason: Object.fromEntries([...reasons].map(([reason, value]) => [reason, label(value, 'elements')])),
      notReached: label(count('not-reached'), 'elements'),
      matches: label(totalFound, 'matches', !exact),
      matchCap: options.matchCap,
      matchesNotShown: label(Math.max(0, totalFound - kept), 'matches', !exact),
      comparisons: { spent: spend.spent, budget: options.comparisons },
      complete,
      ...(spend.stoppedIn === undefined || spend.stoppedIn === '' ? {} : { stoppedIn: spend.stoppedIn }),
    },
  };
}

/** What the event of a screening step holds of its run: counts by state and by reason of skipping, never a value. The model does not read them. */
function countsOf(coverage: ScreeningCoverage): Record<string, number> {
  return {
    screened: coverage.screened.value,
    partlyScreened: coverage.partlyScreened.value,
    matched: coverage.matched.value,
    skipped: coverage.skipped.value,
    notReached: coverage.notReached.value,
    matches: coverage.matches.value,
    matchesNotShown: coverage.matchesNotShown.value,
    comparisons: coverage.comparisons.spent,
    ...Object.fromEntries(Object.entries(coverage.skippedByReason).map(([reason, count]) => [`skipped.${reason}`, count.value])),
  };
}

/** The quality of each count the event carries, by its name: the labels of the run's own figures, and exact for the counts of elements and comparisons that are known. */
function labelsOf(coverage: ScreeningCoverage): Record<string, 'exact' | 'lowerBound'> {
  return {
    references: 'exact',
    screened: coverage.screened.quality,
    partlyScreened: coverage.partlyScreened.quality,
    matched: coverage.matched.quality,
    skipped: coverage.skipped.quality,
    notReached: coverage.notReached.quality,
    matches: coverage.matches.quality,
    matchesNotShown: coverage.matchesNotShown.quality,
    comparisons: 'exact',
    ...Object.fromEntries(Object.entries(coverage.skippedByReason).map(([reason, count]) => [`skipped.${reason}`, count.quality])),
  };
}

/** The count labels the event carries: every figure above is exact or a lower bound. */
const qualitiesOf = (coverage: ScreeningCoverage): readonly ('exact' | 'lowerBound')[] => [...new Set([coverage.screened, coverage.partlyScreened, coverage.matched, coverage.skipped, coverage.notReached, coverage.matches, coverage.matchesNotShown].map((count) => count.quality))];

/** The view key of an entity the model was given a key for; none for a relationship or a key it was not given. */
const entityKeyOf = (held: ElementKey | undefined): string | undefined => (held?.kind === 'entity' ? entityViewKey(held.ref) : undefined);

/**
 * `screen_list` as Neburyx builds it (no starter factory): the model names elements by reference, and the host has resolved them through the gate with the request's mask before this runs. Only the mapped name and identifier
 * properties the gate returned unmasked are compared, with every approved list. An element that cannot be screened is skipped with its reason and is never "no match". The full result goes to the store; the model gets one fixed
 * sentence and an opaque ID.
 */
export function screenListTool(options: ScreenListOptions): HostTool {
  const lists = options.watchlists.lists();
  const kinds = new Set(lists.flatMap((list) => list.identifierKinds));
  /** The screenings this tool kept in the step that is running, until the step is recorded. */
  const pending: string[] = [];
  return {
    kind: 'screening',
    settled: (recorded) => {
      for (const id of pending.splice(0)) options.settle(id, recorded);
    },
    lists: lists.map((list) => ({ listId: list.listId, sha256: list.sha256 })),
    references: { argument: 'elements', maxReferences: MAX_READ_REFS, silent: true, ...(options.tokens === undefined ? {} : { translate: (name: string) => entityKeyOf(options.tokens?.().get(name)) }) },
    counts: (args) => ({ references: Array.isArray(args.elements) ? args.elements.length : 0 }),
    implementation: {
      descriptor: DESCRIPTOR,
      description: DESCRIPTION,
      schema,
      run: (args) => {
        if (lists.length === 0) return Promise.resolve({ status: 'refused', code: 'no-list-loaded' });
        const named = stepReferences();
        if (named === undefined) return Promise.resolve({ status: 'failed', code: 'no-references' });
        const resolved = new Map(named.resolved.map((entry) => [entry.key, entry] as const));
        const spend: Spend = { left: options.comparisons, spent: 0, matchesLowerBound: false };
        const screened: Screened[] = [];
        let stopped = false;
        for (const key of named.requested) {
          if (options.signal.aborted) return Promise.resolve({ status: 'failed', code: 'stopped' });
          // a reference that resolved to nothing needs no comparison, so a spent budget never changes what it is: unavailable, as before the budget ran out
          const held = resolved.get(key);
          if (held === undefined) {
            screened.push(skipped(key, 'unavailable'));
            continue;
          }
          if (stopped || spend.left <= 0) {
            stopped = true;
            screened.push(notReached(key));
            continue;
          }
          screened.push(elementOf(key, held, options, kinds, spend));
          if (spend.stoppedIn !== undefined) stopped = true;
        }
        if (options.signal.aborted) return Promise.resolve({ status: 'failed', code: 'stopped' });
        const complete = !stopped;
        const { elements, coverage } = finish(screened, options, spend, complete);
        recordStepCounts(countsOf(coverage), qualitiesOf(coverage), labelsOf(coverage));
        const screeningId = options.record({
          lists: lists.map(({ listId, version, provenance, sha256, loadedAt, entryCount }) => ({ listId, version, provenance, sha256, loadedAt, entryCount })),
          elements,
          coverage,
        });
        pending.push(screeningId);
        void args;
        const output = { message: SCREEN_LIST_SENTENCE, screeningId };
        return Promise.resolve(complete ? { status: 'ok', output, citations: [] } : { status: 'partial', output, citations: [], omitted: [{ code: 'not-completed' }] });
      },
    },
  };
}
