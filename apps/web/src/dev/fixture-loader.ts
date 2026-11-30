import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import type { ClientState } from '../state/client-state.js';
import type { InvestigationRecord } from '../state/investigation-state.js';
import { DEFAULT_FILTER_HASH, DEFAULT_POLICY_VERSION, elementKey } from '../state/keys.js';
import { generateAddition, generateFixtureGraph } from './fixture-graph.js';

const LOADER_MARKER = 'neburyx-dev-fixture-loader';

/** Synthetic: made-up investigation details so the header has something to show before any real investigation exists. */
export const FIXTURE_RECORD: InvestigationRecord = { title: 'Suspicious linked accounts', caseRef: 'REF-2026-1048', status: 'open', readOnly: false, version: 1, save: { kind: 'saved', at: '2026-10-28T09:42:00Z' } };

export interface LoaderOptions {
  /** Further entities with no relationship, made as copies of the generated ones, for a view with as many rows as a table check needs. */
  readonly extraEntities?: number;
  /** How many connected entities are left out of the loaded refs, so the relationships that join them are loaded but cannot be drawn. */
  readonly withoutEntities?: number;
  /** The extra entities are copies of the first type, each with a value of its own in one property. */
  readonly ownValues?: boolean;
  /** The extra entities are copies of the first type that lists a number property with a unit, each with a decimal value in it; `masked` masks the last copy's value. */
  readonly amounts?: 'plain' | 'masked';
}

/** Fills the client state from a profile: records to server state, refs and a synthetic investigation record to investigation state, pins to presentation state. A refused profile changes nothing. */
export function loadFixture(state: ClientState, profile: SourceProfile, principalId: string, seed: number, options: LoaderOptions = {}): void {
  const generated = generateFixtureGraph(profile, seed);
  const extra = options.amounts === undefined ? copiesOf(profile, generated.nodes, options.extraEntities ?? 0, options.ownValues === true) : amountCopies(profile, generated.nodes, options.extraEntities ?? 0, options.amounts === 'masked');
  const graph = { ...generated, nodes: [...generated.nodes, ...extra] };
  const connected = new Set(graph.edges.flatMap((edge) => [elementKey(edge.from), elementKey(edge.to)]));
  const left = new Set(graph.nodes.map((node) => elementKey(node.ref)).filter((id) => connected.has(id)).slice(0, options.withoutEntities ?? 0));
  const key = { sourceId: profile.sourceId, principalId, policyVersion: DEFAULT_POLICY_VERSION, filterHash: DEFAULT_FILTER_HASH, params: `${LOADER_MARKER}:seed=${seed}`, mask: false };
  state.bindSource(profile.sourceId);
  state.putResult(key, { sourceId: profile.sourceId, nodes: graph.nodes, edges: graph.edges });
  state.setLoaded([key], graph.nodes.map((node) => node.ref).filter((ref) => !left.has(elementKey(ref))), graph.edges.map((edge) => edge.ref));
  state.replacePins(graph.pins.map(elementKey).filter((id) => !left.has(id)));
  state.describeInvestigation(FIXTURE_RECORD);
}

/** The first property the first entity type lists past its state, which copies with values of their own each hold a value of. */
function ownProperty(profile: SourceProfile): { readonly type: string; readonly key: string } | undefined {
  const [entry] = profile.entityTypes;
  const key = entry?.properties.find((name) => name !== entry.stateProperty);
  return entry === undefined || key === undefined ? undefined : { type: entry.type, key };
}

/** Copies of the loaded entities for a large table; with `ownValues`, copies of the first type only, each holding a value no other holds, so a values filter offers one choice per copy. */
function copiesOf(profile: SourceProfile, nodes: readonly GraphNode[], count: number, ownValues: boolean): GraphNode[] {
  const own = ownValues ? ownProperty(profile) : undefined;
  const pool = own === undefined ? nodes : nodes.filter((node) => node.ref.entityType === own.type);
  return Array.from({ length: count }, (_, at) => pool[at % pool.length]).flatMap((node, at) => {
    if (node === undefined) return [];
    const stableId = `${node.ref.stableId}-copy-${at}`;
    const properties = own === undefined ? node.properties : [...node.properties.filter((property) => property.key !== own.key), { key: own.key, value: stableId, dataClass: 'text' as const, masked: false }];
    return [{ ...node, ref: { ...node.ref, stableId }, display: { ...node.display, title: `${node.display.title} ${at}` }, properties }];
  });
}

/** The first number property with a unit, and the first type that lists it. */
function amountProperty(profile: SourceProfile): { readonly type: string; readonly key: string } | undefined {
  for (const entry of profile.entityTypes) {
    const key = entry.properties.find((name) => entry.filterKinds?.[name] === 'number' && entry.propertyDisplay?.[name]?.unit !== undefined);
    if (key !== undefined) return { type: entry.type, key };
  }
  return undefined;
}

/** Copies of the entities of the type with an amount, each with a decimal amount of its own, up to 999.99; with `maskLast`, the last copy's amount is masked. */
function amountCopies(profile: SourceProfile, nodes: readonly GraphNode[], count: number, maskLast: boolean): GraphNode[] {
  const amount = amountProperty(profile);
  const pool = amount === undefined ? [] : nodes.filter((node) => node.ref.entityType === amount.type);
  return Array.from({ length: count }, (_, at) => pool[at % pool.length]).flatMap((node, at) => {
    if (node === undefined || amount === undefined) return [];
    const stableId = `${node.ref.stableId}-amount-${at}`;
    const value = maskLast && at === count - 1 ? { value: '•••', dataClass: 'text' as const, masked: true } : { value: ((at * 7919) % 100_000) / 100, dataClass: 'number' as const, masked: false };
    const properties = [...node.properties.filter((property) => property.key !== amount.key), { key: amount.key, ...value }];
    return [{ ...node, ref: { ...node.ref, stableId }, display: { ...node.display, title: `${node.display.title} ${at}` }, properties }];
  });
}

export const ADDED_ENTITIES = 25;

export const DISPLACED_ENTITIES = 10;

/** Stands in for dragging some entities far from where they are: puts the first unpinned entities, in the loaded order, far away from the rest, through the store function a drag uses. */
export function displaceFixtureEntities(state: ClientState, count: number = DISPLACED_ENTITIES): number {
  const pins = state.presentation.view.getState().pins;
  const keys = state.investigation.getState().nodeRefs.map(elementKey).filter((key) => !pins.has(key)).slice(0, count);
  state.presentation.setPositions(new Map(keys.map((key, index) => [key, { x: 6000 + index * 40, y: -6000 + index * 40 }] as const)));
  return keys.length;
}

export interface Added {
  readonly entities: number;
  readonly relationships: number;
}

/** Stands in for an expand until there is one: loads `ADDED_ENTITIES` more entities, each joined to one already loaded, as a result of its own, so the next call adds different ones. */
export function addFixtureEntities(state: ClientState, profile: SourceProfile, principalId: string): Added {
  const loaded = state.loadedGraph();
  const round = state.investigation.getState().resultKeys.length;
  const addition = generateAddition(profile, loaded.nodes, ADDED_ENTITIES, round);
  const key = { sourceId: profile.sourceId, principalId, policyVersion: DEFAULT_POLICY_VERSION, filterHash: DEFAULT_FILTER_HASH, params: `${LOADER_MARKER}:add=${round}`, mask: false };
  state.putResult(key, { sourceId: profile.sourceId, nodes: addition.nodes, edges: addition.edges });
  const investigation = state.investigation.getState();
  state.setLoaded([...investigation.resultKeys, key], [...investigation.nodeRefs, ...addition.nodes.map((node) => node.ref)], [...investigation.edgeRefs, ...addition.edges.map((edge) => edge.ref)]);
  return { entities: addition.nodes.length, relationships: addition.edges.length };
}
