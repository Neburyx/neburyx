import { MAX_READ_REFS, type GraphNode, type ScreeningRoles, type WatchlistInfo, type WatchlistMatch, type WatchlistsCapability } from '@neburyx/contracts';
import { stepReferences, type HostTool, type ResolvedReference } from '@neburyx/ee-assistant-agent';
import { z } from 'zod';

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
type NotComparedReason = 'masked' | 'empty-or-too-long' | 'past-the-first-ten' | 'no-list-for-kind';

interface ElementMatch extends Omit<WatchlistMatch, 'term'> {
  /** The term that matched, by the mapped property it came from and its kind; never its value. */
  readonly term: { readonly kind: 'name' | 'identifier'; readonly property: string; readonly identifierKind?: string };
}

interface ScreenedElement {
  /** The element's key, as the person's view names it. */
  readonly key: string;
  readonly entityType?: string;
  readonly state: 'screened' | 'partly-screened' | 'skipped';
  readonly skipReason?: SkipReason;
  readonly notCompared: readonly { readonly reason: NotComparedReason; readonly count: number }[];
  readonly matches: readonly ElementMatch[];
}

/** One finished screening, as the store of story 5 keeps it: element keys, reasons and matches, no value of a list entry or of an element. */
export interface ScreeningRun {
  readonly lists: readonly Pick<WatchlistInfo, 'listId' | 'version' | 'provenance' | 'sha256' | 'loadedAt' | 'entryCount'>[];
  readonly elements: readonly ScreenedElement[];
}

export interface ScreenListOptions {
  readonly watchlists: WatchlistsCapability;
  /** The roles the mapping declares for the source, by entity type. */
  readonly roles: ReadonlyMap<string, ScreeningRoles>;
  /** Keeps a finished screening and returns its opaque ID. */
  readonly record: (run: ScreeningRun) => string;
  readonly signal: AbortSignal;
}

const schema = z.strictObject({ elements: z.array(z.string().min(1).max(1024)).min(1).max(MAX_READ_REFS) });

const DESCRIPTOR = {
  name: SCREEN_LIST_TOOL,
  version: '1.0.0',
  kind: 'screening',
  costClass: 'medium',
  inputSchema: { type: 'object', properties: { elements: { type: 'array', minItems: 1, maxItems: MAX_READ_REFS, items: { type: 'string', minLength: 1, maxLength: 1024 } } }, required: ['elements'], additionalProperties: false },
  outputSchema: { type: 'object', properties: { message: { type: 'string' }, screeningId: { type: 'string' } }, required: ['message', 'screeningId'], additionalProperties: false },
} as const;

const DESCRIPTION = 'Screens the elements you name, by reference, against the operator\'s lists. It returns only that screening ran and an ID; the investigator reads the results in Screening.';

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
    const value = textOf(property.value);
    if (value === undefined) return;
    if (value.trim() === '' || value.length > MAX_TERM_LENGTH) return void bump(counts, 'empty-or-too-long');
    if (term.kind === 'identifier' && !kinds.has(term.identifierKind ?? '')) return void bump(counts, 'no-list-for-kind');
    if (into.length >= MAX_TERMS_PER_KIND) return void bump(counts, 'past-the-first-ten');
    into.push({ ...term, value });
  };
  for (const key of roles.names) take(names, { kind: 'name', property: key }, byKey.get(key));
  for (const identifier of roles.identifiers) take(identifiers, { kind: 'identifier', property: identifier.property, identifierKind: identifier.kind }, byKey.get(identifier.property));
  return { terms: [...names, ...identifiers], counts, mapped: true };
}

const matchSort = (a: ElementMatch, b: ElementMatch): number => b.score - a.score || (a.listId < b.listId ? -1 : a.listId > b.listId ? 1 : 0) || (a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0);

/** Screens one element's terms, one call each so that a term the library refuses names itself and the others still run. */
function screenElement(key: string, node: GraphNode, plan: Plan, watchlists: WatchlistsCapability): ScreenedElement {
  const counts = new Map(plan.counts);
  const matches: ElementMatch[] = [];
  let compared = 0;
  for (const term of plan.terms) {
    const outcome = watchlists.screen(term.kind === 'name' ? { names: [term.value] } : { identifiers: [{ kind: term.identifierKind ?? '', value: term.value }] });
    if (!outcome.ok) {
      bump(counts, 'empty-or-too-long');
      continue;
    }
    compared += 1;
    for (const match of outcome.value.matches) {
      const { term: _term, ...rest } = match;
      matches.push({ ...rest, term: { kind: term.kind, property: term.property, ...(term.identifierKind === undefined ? {} : { identifierKind: term.identifierKind }) } });
    }
  }
  const notCompared = [...counts].map(([reason, count]) => ({ reason, count }));
  const entityType = node.ref.entityType;
  if (compared === 0) return { key, entityType, state: 'skipped', skipReason: skipReasonOf(plan, counts), notCompared: [], matches: [] };
  return { key, entityType, state: notCompared.length === 0 ? 'screened' : 'partly-screened', notCompared, matches: matches.sort(matchSort) };
}

/** Why an element with nothing compared was skipped: masked values first (a masked value must read as masked, never as empty), then the lack of any mapped property, then a kind no list carries. */
function skipReasonOf(plan: Plan, counts: Counts): SkipReason {
  if ((counts.get('masked') ?? 0) > 0) return 'masked';
  if (!plan.mapped) return 'no-roles';
  if ((counts.get('no-list-for-kind') ?? 0) > 0 && (counts.get('empty-or-too-long') ?? 0) === 0) return 'no-list-for-kind';
  return 'nothing-to-compare';
}

const skipped = (key: string, reason: SkipReason, entityType?: string): ScreenedElement => ({ key, ...(entityType === undefined ? {} : { entityType }), state: 'skipped', skipReason: reason, notCompared: [], matches: [] });

function elementOf(key: string, resolved: ResolvedReference | undefined, options: ScreenListOptions, kinds: ReadonlySet<string>): ScreenedElement {
  if (resolved === undefined) return skipped(key, 'unavailable');
  const { node } = resolved;
  if (resolved.kind !== 'entity' || node === undefined) return skipped(key, 'no-roles');
  if (resolved.masked) return skipped(key, 'masked', node.ref.entityType);
  return screenElement(key, node, planOf(node, options.roles.get(node.ref.entityType), kinds), options.watchlists);
}

/**
 * `screen_list` as Neburyx builds it (no starter factory): the model names elements by reference, and the host has resolved them through the gate with the request's mask before this runs. Only the mapped name and identifier
 * properties the gate returned unmasked are compared, with every approved list. An element that cannot be screened is skipped with its reason and is never "no match". The full result goes to the store; the model gets one fixed
 * sentence and an opaque ID.
 */
export function screenListTool(options: ScreenListOptions): HostTool {
  const lists = options.watchlists.lists();
  const kinds = new Set(lists.flatMap((list) => list.identifierKinds));
  return {
    kind: 'screening',
    lists: lists.map((list) => ({ listId: list.listId, sha256: list.sha256 })),
    references: { argument: 'elements', maxReferences: MAX_READ_REFS, silent: true },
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
        const elements = named.requested.map((key) => elementOf(key, resolved.get(key), options, kinds));
        const screeningId = options.record({
          lists: lists.map(({ listId, version, provenance, sha256, loadedAt, entryCount }) => ({ listId, version, provenance, sha256, loadedAt, entryCount })),
          elements,
        });
        void args;
        return Promise.resolve({ status: 'ok', output: { message: SCREEN_LIST_SENTENCE, screeningId }, citations: [] });
      },
    },
  };
}
