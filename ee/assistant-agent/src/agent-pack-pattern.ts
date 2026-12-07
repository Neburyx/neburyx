import './tracing-guard-load.js';
import type { ReadToolSpec } from '@neburyx-kit/agent-kit';
import type { Coverage, OperationDescriptor, ReadResult, ToolResult } from '@neburyx-kit/contracts';
import { z } from 'zod';
import { AGENT_FINDING_REFERENCES_MAX, PACK_PATTERN_TEMPLATE_ID, type AgentStepFinding, type GraphEdge, type GraphNode, type PackPattern, type PatternMatch, type TemplateRunOk } from '@neburyx/contracts';
import type { GateAnswer, GateOperation, Projected } from '@neburyx/ee-ai-runtime';
import type { HostTool } from './host-dispatch.js';
import { refsOfCitations, viewKeysOf } from './read-record.js';
import { edgeElement } from './starter-get-elements.js';

type Element = Extract<ReadResult, { status: 'ok' }>['elements'][number];
type Ref = { readonly sourceId: string; readonly entityType: string; readonly stableId: string };

/** The most gate reads one run of a pack pattern makes: the estimate's probe and the page, each of at most two source calls, as a saved pattern's run makes them. */
export const PACK_PATTERN_GATE_READS = 4;

/**
 * The most entities and relationships one match of any form holds besides the start: a definition's entity and relationship for each of at most four hops (8); a preset's match, the entity it was reached through and at most five shared
 * entities with a relationship from each side to each (17), the most evidence the gate shows for one match. A page is cut to this bound, so what the gate adds beside the matches never passes it.
 */
export const PACK_PATTERN_MATCH_KEYS = 17;

/** The code of an answer that is not the run of this pack pattern. */
const NOT_A_PATTERN_ANSWER_CODE = 'not-a-pack-pattern-answer';

const text = { type: 'string', minLength: 1 } as const;
const entity = { type: 'object', properties: { entityType: text, stableId: text }, required: ['entityType', 'stableId'], additionalProperties: false } as const;

const keyOf = (ref: Ref): string => JSON.stringify([ref.sourceId, ref.entityType, ref.stableId]);
/** An entity of the answer as the library holds it: its reference only, so no value of the pattern's elements is carried. */
const refElement = (node: GraphNode): Element => ({ ref: node.ref, values: [] });

/** The elements of each match, as references: the start, the entities between and the match for a definition; the match, the entity between and the entities joining it to the start for a preset. */
interface MatchGroup {
  readonly refs: readonly unknown[];
  /** Every member of the match is shown and kept, so its size is exact. */
  readonly whole: boolean;
}

/** The answer's entities the caller may inspect, the relationships among them, and each match's group of them; nothing the caller may not see is counted or named. */
function shownOf(nodes: readonly GraphNode[], edges: readonly GraphEdge[], anchor: Ref) {
  const shown = nodes.filter((node) => node.authorization.canInspect);
  const keys = new Set([keyOf(anchor), ...shown.map((node) => keyOf(node.ref))]);
  const visibleEdges = edges.filter((edge) => keys.has(keyOf(edge.from)) && keys.has(keyOf(edge.to)));
  const left = nodes.length - shown.length + (edges.length - visibleEdges.length);
  return { shown, keys, visibleEdges, left };
}

/** A group of entity keys and the relationships among them, as references. */
function groupOf(members: readonly Ref[], edges: readonly GraphEdge[], keys: ReadonlySet<string>): MatchGroup | undefined {
  const inGroup = new Set(members.map(keyOf).filter((key) => keys.has(key)));
  const joined = edges.filter((edge) => inGroup.has(keyOf(edge.from)) && inGroup.has(keyOf(edge.to)));
  if (inGroup.size === 0) return undefined;
  return { refs: [...members.filter((member) => keys.has(keyOf(member))), ...joined.map((edge) => edge.ref)], whole: inGroup.size === new Set(members.map(keyOf)).size };
}

function definitionGroups(matches: readonly PatternMatch[], anchor: Ref, edges: readonly GraphEdge[], keys: ReadonlySet<string>): MatchGroup[] {
  return matches.flatMap((entry) => {
    const group = groupOf([anchor, ...entry.through.filter((ref): ref is Ref => ref !== null), entry.match], edges, keys);
    // an entity between that the gate could not name leaves the path short of what it holds
    return group === undefined ? [] : [{ ...group, whole: group.whole && !entry.through.includes(null) }];
  });
}

/** A preset's match with the entity it was reached through and every shown entity that joins it to the start (a shared attribute). */
function presetGroups(answer: TemplateRunOk, anchor: Ref, edges: readonly GraphEdge[], keys: ReadonlySet<string>, allEdges: readonly GraphEdge[]): MatchGroup[] {
  const neighbours = (of: Ref): Set<string> => new Set(allEdges.flatMap((edge) => (keyOf(edge.from) === keyOf(of) ? [keyOf(edge.to)] : keyOf(edge.to) === keyOf(of) ? [keyOf(edge.from)] : [])));
  const fromAnchor = neighbours(anchor);
  return answer.matchIds.flatMap((match) => {
    const through = answer.links?.find((link) => keyOf(link.match) === keyOf(match))?.through;
    const shared = [...neighbours(match)].filter((key) => fromAnchor.has(key));
    const sharedRefs = answer.nodes.filter((node) => shared.includes(keyOf(node.ref))).map((node) => node.ref);
    const group = groupOf([anchor, ...(through === undefined ? [] : [through]), ...sharedRefs, match], edges, keys);
    return group === undefined ? [] : [group];
  });
}

const exact = (value: number, scope: string) => ({ quality: 'exact' as const, value, scope });

/** The view key of an element reference, in the form a match group names it or the form the library lists it. */
const elementKey = (ref: unknown): string => viewKeysOf(refsOfCitations({ status: 'ok', output: {}, citations: [{ kind: 'element', ref }] } as unknown as ToolResult))[0] ?? JSON.stringify(ref);

/**
 * One page of a pack pattern's answer as the library states it: the shown entities and relationships as references, cut to the keys one page may add with the matches' own first, the matches counted as the gate labelled them, and each
 * match's group for its finding, naming only what was kept.
 */
function projectAnswer(answer: GateAnswer, anchor: Ref, pageSize: number): Projected {
  if (answer.kind !== 'run' || answer.result.templateId !== PACK_PATTERN_TEMPLATE_ID) throw new Error(NOT_A_PATTERN_ANSWER_CODE);
  const result = answer.result.result;
  // a heavy stop is read by the gate reader before this projection, as a page with nothing retrieved
  if (result.status !== 'ok') return { elements: [] };
  const { shown, keys, visibleEdges, left } = shownOf(result.nodes, result.edges, anchor);
  const groups = 'matches' in result ? definitionGroups(result.matches, anchor, visibleEdges, keys) : presetGroups(result, anchor, visibleEdges, keys, result.edges);
  const more = 'nextCursor' in result && result.nextCursor !== undefined;
  const all: Element[] = [...shown.map(refElement), ...visibleEdges.map(edgeElement)];
  const inMatches = new Set(groups.flatMap((group) => group.refs.map(elementKey)));
  const ordered = [...all.filter((element) => inMatches.has(elementKey(element.ref))), ...all.filter((element) => !inMatches.has(elementKey(element.ref)))];
  const elements = ordered.slice(0, 1 + pageSize * PACK_PATTERN_MATCH_KEYS);
  const kept = new Set(elements.map((element) => elementKey(element.ref)));
  const keptGroups = groups
    .map((group) => {
      const refs = group.refs.filter((ref) => kept.has(elementKey(ref)));
      return { refs, whole: group.whole && refs.length === group.refs.length };
    })
    .filter((group) => group.refs.length > 0);
  const notShown = left > 0 || elements.length < ordered.length;
  return {
    elements,
    retrieved: exact(keptGroups.length, 'page'),
    scope: 'page',
    notRetrieved: more ? { quality: 'unknown', scope: 'not-retrieved' } : exact(0, 'not-retrieved'),
    ...(notShown ? { notRead: [{ code: 'not-shown' }] } : {}),
    // each match's group of references, for its finding, the gate's own count of the matches with its label, and whether more matches are left past this page
    data: JSON.parse(JSON.stringify({ matches: keptGroups.map((group) => ({ refs: group.refs, whole: group.whole })), count: result.count, more })) as NonNullable<Projected['data']>,
    ...(more ? { stop: 'page' as const } : {}),
  };
}

/** The operation a run registers for one pack pattern: the start entity and the page, bound to the pattern by its id and the list version, and nothing else open. */
function packPatternOperation(options: { readonly name: string; readonly pattern: PackPattern; readonly listVersion: string; readonly sourceId: string; readonly pageSize: number }): GateOperation {
  const descriptor: OperationDescriptor = { name: options.name, version: '1.0.0', parameters: { type: 'object', properties: { entity }, required: ['entity'], additionalProperties: false } };
  return {
    descriptor,
    bound: { kind: 'page-limit', parameter: 'limit', max: options.pageSize, fallback: options.pageSize },
    resumable: true,
    maxGateReads: PACK_PATTERN_GATE_READS,
    bind: (parameters) => {
      const given = parameters as { readonly entity: { readonly entityType: string; readonly stableId: string }; readonly limit: number };
      const ref = { entityType: given.entity.entityType, stableId: given.entity.stableId };
      // the start is kept for the projection of this call's answer, which groups each match from it
      return { kind: 'run', input: { templateId: PACK_PATTERN_TEMPLATE_ID, params: { patternId: options.pattern.id, listVersion: options.listVersion, ref, limit: given.limit } }, carry: { sourceId: options.sourceId, ...ref } satisfies Ref };
    },
    project: (answer) => projectAnswer(answer, anchorOf(answer), options.pageSize),
  };
}

/** The start this call was bound to, as its bind kept it; an answer without it is not one of this operation's. */
function anchorOf(answer: GateAnswer): Ref {
  const carry = answer.carry as Partial<Ref> | undefined;
  if (typeof carry?.sourceId !== 'string' || typeof carry.entityType !== 'string' || typeof carry.stableId !== 'string') throw new Error(NOT_A_PATTERN_ANSWER_CODE);
  return { sourceId: carry.sourceId, entityType: carry.entityType, stableId: carry.stableId };
}

const argumentsSchema = z.strictObject({ entity: z.strictObject({ entityType: z.string().min(1), stableId: z.string().min(1) }) });

/**
 * The tool of one pack pattern on a run's dispatch, named by its position so no pack word is in its name: it reads one page of the pattern from one start entity through the gate, and its findings are its matches, each naming
 * only the references of its own group.
 */
export function packPatternTool(options: { readonly position: number; readonly name: string; readonly pattern: PackPattern; readonly listVersion: string; readonly sourceId: string; readonly pageSize: number; readonly record: (coverage: Coverage) => string }) {
  const operationName = `${options.name}_run`;
  const spec: ReadToolSpec = {
    descriptor: {
      name: options.name,
      version: '1.0.0',
      kind: 'read',
      costClass: 'low',
      inputSchema: { type: 'object', properties: { entity }, required: ['entity'], additionalProperties: false },
      outputSchema: { type: 'object', properties: { matches: { type: 'array' }, more: { type: 'boolean' }, coverageKey: text }, required: ['matches', 'more'], additionalProperties: false },
    },
    description: 'Runs one pattern of the pack from one entity.',
    schema: argumentsSchema,
    toParameters: (args) => ({ entity: argumentsSchema.parse(args).entity }),
    toResult: (read): ToolResult => {
      const listed = read.elements.map((element) => element.ref);
      const coverageKey = options.record(read.coverage);
      const matches = Array.isArray(read.data?.['matches']) ? read.data['matches'] : [];
      const more = read.data?.['more'] === true;
      const base = { output: { matches, more, coverageKey }, citations: [{ kind: 'coverage' as const, key: coverageKey }, ...listed.map((ref) => ({ kind: 'element' as const, ref }))], coverage: read.coverage };
      if (read.status === 'partial') return { status: 'partial', ...base, omitted: read.notRead } as ToolResult;
      return { status: 'ok', ...base } as ToolResult;
    },
  };
  const findings = ((_args, result) => {
    if (result.status !== 'ok' && result.status !== 'partial') return [];
    const { matches, more } = result.output as { matches?: unknown; more?: unknown };
    if (!Array.isArray(matches)) return [];
    // a match's own path is whole once it is shown; a finding is partial only when more matches are left past the page, not when an entity outside its path is not shown
    const partial = more === true;
    return matches.flatMap((match): AgentStepFinding[] => {
      const refs = typeof match === 'object' && match !== null && Array.isArray((match as { refs?: unknown }).refs) ? (match as { refs: unknown[] }).refs : [];
      // a match with a member not shown or cut from the page names fewer than it holds, so its size is a lower bound
      const whole = (match as { whole?: unknown }).whole === true;
      const references = viewKeysOf(refsOfCitations({ status: 'ok', output: {}, citations: refs.map((ref) => ({ kind: 'element', ref })) } as unknown as ToolResult));
      if (references.length === 0) return [];
      return [{ kind: 'pattern-match', references: references.slice(0, AGENT_FINDING_REFERENCES_MAX), position: options.position, partial, notDone: [], size: { quality: whole && references.length <= AGENT_FINDING_REFERENCES_MAX ? 'exact' : 'lowerBound', value: references.length } }];
    });
  }) satisfies NonNullable<HostTool['findings']>;
  return {
    name: options.name,
    spec,
    operationName,
    operation: { ...packPatternOperation({ name: operationName, pattern: options.pattern, listVersion: options.listVersion, sourceId: options.sourceId, pageSize: options.pageSize }) },
    reads: PACK_PATTERN_GATE_READS,
    /** One page at most: the host's page size of matches; more left is a page stop, and no further page is followed. */
    rowsAtMost: (() => options.pageSize) satisfies NonNullable<HostTool['rowsAtMost']>,
    /** Every key one page can add: its matches times the keys one match holds, and the start. */
    keysPerPage: 1 + options.pageSize * PACK_PATTERN_MATCH_KEYS,
    findings,
  };
}
