import { COMMUNITY_POLICY_VERSION, ExtensionRefusal, MAX_READ_REFS, readViewKeys, screeningParamsSchema, screeningQuerySchema, screeningResponseSchema, sourceVersionNow, storedCopyOf, sameAllowance, type AuditSink, type ElementRefs, type ExtensionRequest, type ExtensionRoute, type GraphNode, type ScreeningResponse, type ScreeningRoles, type StoredElements } from '@neburyx/contracts';
import { gateClientOf } from '@neburyx/ee-ai-runtime';
import { capMatches, type ScreeningRun } from './screen-list.js';
import type { FoundScreening, ScreeningStore } from './screening-store.js';
import { requireThreadSource, storeThreadDelivery } from './thread-delivery.js';

const SCREENING_URL = '/v1/investigations/:id/screenings/:screeningId';
const SCREENING_READ_ACTION = 'screening.read';

type Element = ScreeningRun['elements'][number];
type ScreenedLabel = ScreeningRun['coverage']['screened'];

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([name, item]) => `${JSON.stringify(name)}:${canonical(item)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
};

/** The properties of an entity type that were compared: the mapped names and identifiers. */
const comparedKeys = (roles: ScreeningRoles): ReadonlySet<string> => new Set([...roles.names, ...roles.identifiers.map((identifier) => identifier.property)]);

/** Whether the viewer may see an element's screened properties now: it resolved, the mapping still says which properties are screened, and none of them is masked for the viewer. With no such declaration nothing can be checked, so nothing is shown. */
const readableNow = (node: GraphNode | undefined, roles: ScreeningRoles | undefined): boolean => node !== undefined && roles !== undefined && !node.properties.some((property) => property.masked && comparedKeys(roles).has(property.key));

const gone = (element: Element, reason: 'unavailable' | 'masked'): Element => ({ key: element.key, ...(element.entityType === undefined ? {} : { entityType: element.entityType }), state: 'skipped', skipReason: reason, notCompared: [], matches: [], matchedCount: 0 });

const label = (value: number, scope: string, lowerBound = false): ScreenedLabel => ({ quality: lowerBound ? 'lowerBound' : 'exact', value, scope });

/** An element is read again only when what the response says of it is a finding: screened, in part or whole. A skipped or not reached element says nothing of the element's values. */
const needsReading = (element: Element): boolean => element.state === 'screened' || element.state === 'partly-screened';

/** The entities as they read now, in calls of at most the gate's limit of references. */
async function readNow(request: ExtensionRequest, scope: { readonly investigationId: string; readonly sourceId: string; readonly mask: boolean }, entities: ElementRefs['entities']): Promise<GraphNode[]> {
  const { readElements } = gateClientOf(request);
  if (readElements === undefined) throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
  const nodes: GraphNode[] = [];
  for (let start = 0; start < entities.length; start += MAX_READ_REFS) {
    const refs: ElementRefs = { entities: entities.slice(start, start + MAX_READ_REFS), edges: [], aggregates: [], derived: [] };
    nodes.push(...(await readElements({ investigationId: scope.investigationId, sourceId: scope.sourceId, mask: scope.mask, signal: request.signal }, refs)).nodes);
  }
  return nodes;
}

/**
 * Reads again, through the gate and for this viewer, every element whose result is a finding, in calls of at most the gate's limit of references. An element that no longer resolves, or whose compared properties are masked for the
 * viewer now, becomes a skipped element (unavailable or masked) and loses its matches: a stored result is never a match or a "no match" the viewer could not have got today. Where `alreadyRead` holds the entities of this request's own
 * check, nothing more is read: a second read could find fewer than the check did, and would name an element the person may no longer see.
 */
async function recheck(request: ExtensionRequest, scope: { readonly investigationId: string; readonly sourceId: string; readonly mask: boolean }, elements: readonly Element[], alreadyRead?: readonly GraphNode[]): Promise<Element[]> {
  const roles = request.screeningRoles?.(scope.sourceId);
  const refsOf = new Map<string, { readonly identity: string; readonly refs: ElementRefs }>();
  for (const element of elements) {
    if (!needsReading(element)) continue;
    const read = readViewKeys([element.key], scope.sourceId);
    const [entity] = read.ok ? read.refs.entities : [];
    if (entity !== undefined && read.ok) refsOf.set(element.key, { identity: canonical(entity), refs: read.refs });
  }
  const read = alreadyRead ?? (await readNow(request, scope, [...refsOf.values()].flatMap(({ refs }) => refs.entities)));
  const nodes = new Map(read.map((node) => [canonical(node.ref), node]));
  return elements.map((element) => {
    if (!needsReading(element)) return element;
    const held = refsOf.get(element.key);
    const node = held === undefined ? undefined : nodes.get(held.identity);
    if (node === undefined) return gone(element, 'unavailable');
    const declared = roles?.get(element.entityType ?? '');
    return declared === undefined ? gone(element, 'unavailable') : readableNow(node, declared) ? element : gone(element, 'masked');
  });
}

/**
 * Whether a held screening may be served under the person's access now: made under the access they have on the source, a grant elsewhere aside, and not with the mask off where this read masks. With no sign-in there is nothing to differ.
 */
const madeUnderThisAccess = (held: FoundScreening, sourceVersion: string | undefined, mask: boolean): boolean =>
  sourceVersion === COMMUNITY_POLICY_VERSION || (sameAllowance(held.policyVersion, sourceVersion) && (held.mask || !mask));

/**
 * The elements the person may still be told of. Nothing of a source since removed or re-pointed is served, and where their access hides a type every element the screening holds, screened or not, is read again: one that does not come back,
 * or that no reference names, is left out. A check that cannot finish rejects with why, so that an empty result is never mistaken for one with nothing found.
 */
async function stillHeld(request: ExtensionRequest, scope: { readonly investigationId: string; readonly sourceId: string; readonly madeUnder: string | undefined; readonly readNodes: { readonly mask: boolean } }, elements: readonly Element[]): Promise<{ readonly restricted: boolean; readonly elements: readonly Element[]; readonly read?: readonly GraphNode[] }> {
  if (request.checkStored === undefined) throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
  const held = elements.map((element) => ({ element, copy: storedCopyOf(element.key, scope.sourceId) }));
  const { restricted, sourceChanged, copies, nodes } = await request.checkStored({ ...scope, rejectUnfinished: true }, held.map(({ copy }) => copy));
  if (sourceChanged) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
  if (!restricted) return { restricted, elements };
  // a second read could find fewer than the check did and name an element the person may no longer see, so there is none
  if (nodes === undefined) throw new Error('the check of stored copies gave no entities');
  const named = ({ entities, relationships }: StoredElements): boolean => entities.length + relationships.length > 0;
  return { restricted, elements: held.filter(({ copy }, at) => named(copy) && copies[at] === 'checked').map(({ element }) => element), read: nodes };
}

/** The size and coverage of what is shown: the counts of the elements as they read now, and the matches of the elements still shown as findings. The figures of the run itself (the cap, the comparisons, whether it finished) stand. */
function coverageOf(stored: ScreeningRun['coverage'], elements: readonly Element[]): ScreeningResponse['coverage'] {
  const count = (state: Element['state']): number => elements.filter((element) => element.state === state).length;
  const reasons = new Map<string, number>();
  for (const element of elements) if (element.skipReason !== undefined) reasons.set(element.skipReason, (reasons.get(element.skipReason) ?? 0) + 1);
  const total = elements.reduce((sum, element) => sum + element.matchedCount, 0);
  const shown = elements.reduce((sum, element) => sum + element.matches.length, 0);
  const complete = stored.complete;
  const matchesBound = stored.matches.quality === 'lowerBound';
  return {
    screened: label(count('screened'), 'elements'),
    partlyScreened: label(count('partly-screened'), 'elements'),
    matched: label(elements.filter((element) => element.matchedCount > 0).length, 'elements', matchesBound),
    skipped: label(count('skipped'), 'elements', false),
    skippedByReason: Object.fromEntries([...reasons].map(([reason, value]) => [reason, label(value, 'elements', false)])),
    notReached: label(count('not-reached'), 'elements', false),
    matches: label(total, 'matches', matchesBound),
    matchCap: stored.matchCap,
    matchesNotShown: label(Math.max(0, total - shown), 'matches', matchesBound),
    comparisons: stored.comparisons,
    complete,
    ...(stored.stoppedIn === undefined ? {} : { stoppedIn: stored.stoppedIn }),
  };
}

const presentMatch = (match: Element['matches'][number]): ScreeningResponse['elements'][number]['matches'][number] => ({
  listId: match.listId,
  version: match.version,
  provenance: match.provenance,
  entryId: match.entryId,
  term: { kind: match.term.kind, ...(match.term.identifierKind === undefined ? {} : { identifierKind: match.term.identifierKind }) },
  score: match.score,
  reasons: match.reasons.map((reason) => ({ code: reason.code, ...(reason.detail === undefined ? {} : { detail: reason.detail }) })),
  explanation: match.explanation,
});

export interface ScreeningRouteOptions {
  readonly store: () => ScreeningStore | undefined;
  readonly durable: () => AuditSink | undefined;
}

/**
 * One screening of the caller's own, in an investigation of theirs on a source they hold the grant of: the result the store holds, with every element read again through the gate for this viewer and this request's mask before it is shown. A screening that is another
 * person's, of another investigation or source, expired or unknown, made under other access or of a source since removed or re-pointed is `NOT_FOUND` with the same body in every case, so the route is not a way to learn that one exists. Where
 * the person's access hides a type, the result holds no figure of its coverage. The response and the logs hold no value of a list or of an element.
 */
export function createScreeningRoute(options: ScreeningRouteOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: SCREENING_URL,
    refusalAction: 'screening.read',
    permission: 'principal',
    capability: 'ai',
    oneDecision: true,
    params: screeningParamsSchema,
    query: screeningQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: screeningResponseSchema,
    answerTags: 'investigation',
    async handler(request: ExtensionRequest): Promise<ScreeningResponse> {
      const { investigation } = request;
      const store = options.store();
      if (investigation === undefined || store === undefined) throw new ExtensionRefusal({ code: 'ASK_UNSUPPORTED', reason: 'not-in-this-edition' });
      await requireThreadSource(request, SCREENING_READ_ACTION, investigation);
      const { screeningId } = screeningParamsSchema.parse(request.params);
      const found = store.find(screeningId, { userId: request.principalId, investigationId: investigation.id, sourceId: investigation.sourceId });
      const mask = screeningQuerySchema.parse(request.query ?? {}).mask === 'true';
      const sourceVersion = await sourceVersionNow(request, investigation.sourceId);
      if (found === undefined || !madeUnderThisAccess(found, sourceVersion, mask)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const { run } = found;
      const held = await stillHeld(request, { investigationId: investigation.id, sourceId: investigation.sourceId, madeUnder: sourceVersion, readNodes: { mask } }, run.elements);
      // the run's cap is applied here, over the elements still readable: a match of an element this viewer can no longer see takes no room from one they can
      const elements = capMatches(await recheck(request, { investigationId: investigation.id, sourceId: investigation.sourceId, mask }, held.elements, held.read), run.coverage.matchCap);
      await storeThreadDelivery(options.durable, request, SCREENING_READ_ACTION, investigation, { resourceType: 'screening', resourceRef: screeningId, detail: { delivered: { items: elements.length } } });
      return {
        screeningId,
        lists: run.lists.map((list) => ({ listId: list.listId, version: list.version, provenance: list.provenance, sha256: list.sha256, loadedAt: list.loadedAt, entryCount: list.entryCount })),
        elements: elements.map((element) => ({ key: element.key, ...(element.entityType === undefined ? {} : { entityType: element.entityType }), state: element.state, ...(element.skipReason === undefined ? {} : { skipReason: element.skipReason }), notCompared: [...element.notCompared], matches: element.matches.map(presentMatch), matchedCount: element.matchedCount })),
        coverage: held.restricted ? { complete: run.coverage.complete } : coverageOf(run.coverage, elements),
      };
    },
  };
}
