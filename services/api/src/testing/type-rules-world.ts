import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { DEGREE_PROBE_ID } from '../gate/templates/degree-probe.js';
import { PRIVILEGES_ID } from '../gate/templates/privileges.js';
import { RELATED_CONTEXT_ID } from '../gate/templates/related-context.js';
import { SCHEMA_INDEXES_ID } from '../gate/templates/schema-indexes.js';
import { SCHEMA_TOKENS_ID } from '../gate/templates/schema-tokens.js';
import { STABLE_ID_DUPLICATES_ID } from '../gate/templates/stable-id-duplicates.js';
import type { SourceModel } from '../mapping/model.js';
import { hiddenSource } from './hidden-types-fixtures.js';
import type { Json } from './mapping.js';
import { plainNode, plainRelationship } from './normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, searchModelOf, type StoredNode, type StoredRelationship } from './search-fixtures.js';
import { fittingSchemaAnswer, SERVER_ROW } from './source-tester.js';

/**
 * The source of the hidden-types tests with links out and two relationship types between people, one of which a rule can hide on its own.
 * Nothing but what a rule on `vault` and `KNOWS` hides is named `vault`, `KNOWS`, `KEPT_IN`, `OPENS`, `Known people` or `acquainted`, or holds `secret`.
 */
export const RULED_SOURCE: Json = hiddenSource({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id', search: ['id', 'name'], link: 'https://people.example.test/{id}' },
    { type: 'member', label: 'Person', stable_id: 'memberId' },
    { type: 'item', label: 'Item', stable_id: 'id', search: ['id', 'name'], reference: ['batch'], filterable: ['name'], link: 'https://items.example.test/{id}' },
    { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id', 'name'], link: 'https://vaults.example.test/{id}' },
  ],
  relationships: [
    { type: 'CALLS', from: 'person', to: 'person', stable_id: 'callId', evidence: ['caseRef'], evidence_link: 'https://records.example.test/{caseRef}' },
    { type: 'KNOWS', from: 'person', to: 'person', stable_id: 'knowId', evidence: ['caseRef'], evidence_link: 'https://known.example.test/{caseRef}' },
    { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId' },
    { type: 'SAW', from: 'person', to: 'item' },
    { type: 'OWNS', from: 'person', to: 'vault' },
    { type: 'KEPT_IN', from: 'item', to: 'vault' },
    { type: 'OPENS', from: 'person', to: 'vault' },
  ],
  derived: [
    { id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1 },
    { id: 'through-vault', from: 'person', to: 'person', via: ['OWNS', 'item', 'KEPT_IN', 'vault', 'OPENS'], rule_version: 1 },
    { id: 'acquainted', from: 'person', to: 'person', via: ['KNOWS', 'person', 'KNOWS'], rule_version: 1 },
  ],
  patterns: [
    { id: 'shared-items', name: 'Shared items', template: 'shared-attribute', bind: { anchor: 'person', attribute: 'item', via: 'OWNS' } },
    { id: 'own-vault', name: 'Own vault', template: 'shared-attribute', bind: { anchor: 'person', attribute: 'vault', via: 'OPENS' } },
    { id: 'owned-items', name: 'Owned items', template: 'linked-entities', bind: { anchor: 'person', target: 'item', via: 'OWNS' } },
    { id: 'known-people', name: 'Known people', template: 'linked-entities', bind: { anchor: 'person', target: 'person', via: 'KNOWS' } },
  ],
});

const stored = (elementId: string, labels: readonly [string, ...string[]], id: string): StoredNode => ({ elementId, label: labels[0], ...(labels.length > 1 ? { alsoLabels: labels.slice(1) } : {}), properties: { id, name: 'needle', batch: 'needle' } });

const P1 = stored('4:s:p1', ['Person'], 'p1');
const P2 = stored('4:s:p2', ['Person'], 'p2');
const I1 = stored('4:s:i1', ['Item'], 'i1');
/** A node of a visible type that also carries the hidden label, so it is hidden whatever else it is. */
const HIDDEN_ITEM = stored('4:s:q1', ['Item', 'Vault'], 'i-secret');
const HIDDEN_VAULT = stored('4:s:v1', ['Vault'], 'v-secret');
const EVERYTHING_HELD = [P1, P2, I1, HIDDEN_ITEM, HIDDEN_VAULT];

const joins = (elementId: string, type: string, from: StoredNode, to: StoredNode, properties: Readonly<Record<string, unknown>> = {}): StoredRelationship => ({ elementId, type, from, to, properties });
const EVERY_RELATIONSHIP = [
  joins('5:s:c1', 'CALLS', P1, P2, { callId: 'c1', caseRef: 'needle' }),
  joins('5:s:k1', 'KNOWS', P1, P2, { knowId: 'k-secret', caseRef: 'needle' }),
  joins('5:s:o1', 'OWNS', P1, I1, { ownId: 'o1' }),
  joins('5:s:s1', 'SAW', P1, I1),
  joins('5:s:s2', 'SAW', P1, HIDDEN_ITEM),
  joins('5:s:o2', 'OWNS', P2, I1, { ownId: 'o2' }),
  joins('5:s:o3', 'OWNS', P1, HIDDEN_ITEM, { ownId: 'o-secret' }),
  joins('5:s:o4', 'OWNS', P2, HIDDEN_ITEM, { ownId: 'o-secret-2' }),
  joins('5:s:o5', 'OWNS', P1, HIDDEN_VAULT),
  joins('5:s:o6', 'OWNS', P2, HIDDEN_VAULT),
  joins('5:s:k2', 'KEPT_IN', I1, HIDDEN_VAULT),
  joins('5:s:p1', 'OPENS', P2, HIDDEN_VAULT),
  joins('5:s:p2', 'OPENS', P1, HIDDEN_VAULT),
];

/** What a source holds. */
interface Graph {
  readonly nodes: readonly StoredNode[];
  readonly relationships: readonly StoredRelationship[];
}

const labelsOf = (node: StoredNode): readonly string[] => [node.label, ...(node.alsoLabels ?? [])];
const plain = (node: StoredNode) => plainNode([...labelsOf(node)], node.properties, node.elementId);
const plainOf = (relationship: StoredRelationship) => plainRelationship(relationship.type, plain(relationship.from), plain(relationship.to), relationship.properties, relationship.elementId);

/** Whether a statement reads this node as this variable: a real server leaves out a node whose label the statement refuses for the variable. */
const reads = (cypher: string, variable: string, node: StoredNode): boolean => !labelsOf(node).some((label) => cypher.includes(`NOT ${variable}:\`${label}\``));

const rowsOf = (rows: readonly Readonly<Record<string, unknown>>[]): ExecuteOutcome => ({ status: 'rows', rows });

interface Reference {
  readonly stableId: unknown;
}

const references = (value: unknown): readonly Reference[] => (Array.isArray(value) ? value.filter((each): each is Reference => typeof each === 'object' && each !== null && 'stableId' in each) : []);

/** The node the statement binds to `variable` by its stable ID, when the statement may read it. */
function bound(graph: Graph, cypher: string, variable: string, stableId: unknown): StoredNode | undefined {
  const match = new RegExp(`MATCH \\(${variable}:\`([^\`]+)\`\\) USING INDEX SEEK ${variable}:\`[^\`]+\`\\(\`([^\`]+)\`\\)`).exec(cypher);
  const [label, property] = [match?.[1] ?? '', match?.[2] ?? ''];
  return graph.nodes.find((node) => labelsOf(node).includes(label) && node.properties[property] === stableId && reads(cypher, variable, node));
}

interface Step {
  readonly types: readonly string[];
  readonly variable: string;
  readonly label: string;
}

interface Found {
  readonly start: StoredNode;
  readonly steps: readonly { readonly relationship: StoredRelationship; readonly end: StoredNode }[];
}

/** Every walk of these steps from the start, over distinct relationships, of the nodes the statement may read. */
function walk(graph: Graph, cypher: string, start: StoredNode, steps: readonly Step[], found: Found = { start, steps: [] }): readonly Found[] {
  const [step, ...rest] = steps;
  if (step === undefined) return [found];
  const at = found.steps.at(-1)?.end ?? start;
  return graph.relationships.flatMap((relationship) => {
    if (!step.types.includes(relationship.type) || found.steps.some((each) => each.relationship === relationship)) return [];
    return [relationship.from, relationship.to]
      .filter((end) => end !== at && (end === relationship.from ? relationship.to : relationship.from) === at && labelsOf(end).includes(step.label) && reads(cypher, step.variable, end))
      .flatMap((end) => walk(graph, cypher, start, rest, { start, steps: [...found.steps, { relationship, end }] }));
  });
}

const pathOf = (found: Found) => ({ $type: 'path', start: plain(found.start), segments: found.steps.map(({ relationship, end }) => ({ relationship: plainOf(relationship), end: plain(end) })) });

const endOf = (found: Found): StoredNode => found.steps.at(-1)?.end ?? found.start;

/** One walk for each node the walks end at, the start left out. */
function byEnd(walks: readonly Found[]): readonly Found[] {
  return [...new Map(walks.filter((each) => endOf(each) !== each.start).map((each) => [endOf(each), each])).values()];
}

/** The labels a `none(…)` or `all(…)` clause of a statement refuses on every node of a whole path. */
function refusedOnPaths(cypher: string): readonly string[] {
  const clauses = [...cypher.matchAll(/any\(n IN nodes\(p\) WHERE ([^)]*)\)|all\(x IN nodes\(p\) WHERE ([^)]*)\)/g)].map((match) => match[1] ?? match[2] ?? '');
  return clauses.flatMap((clause) => [...clause.matchAll(/:`([^`]+)`/g)].map((match) => match[1] ?? ''));
}

const crosses = (found: Found, labels: readonly string[]): boolean => [found.start, ...found.steps.map((step) => step.end)].some((node) => labelsOf(node).some((label) => labels.includes(label)));

/** The steps of a derived rule's statement: `-[:`T`]-(m1:`L`)` for each, the last one `b`. */
function ruleSteps(cypher: string): readonly Step[] {
  const path = /MATCH p = \(a\)(.*?) RETURN p/.exec(cypher)?.[1] ?? '';
  return [...path.matchAll(/-\[:`([^`]+)`\]-\((\w+):`([^`]+)`\)/g)].map((match) => ({ types: [match[1] ?? ''], variable: match[2] ?? '', label: match[3] ?? '' }));
}

/** The relationships of a type at a node, in the direction a pattern writes (`<` before it, `>` after it), whose other end the statement may read as `variable`. */
function around(graph: Graph, cypher: string, at: StoredNode, type: string, inbound: boolean, outbound: boolean, variable: string): readonly { readonly relationship: StoredRelationship; readonly other: StoredNode }[] {
  return graph.relationships.filter((relationship) => relationship.type === type).flatMap((relationship) => {
    const forward = relationship.from === at ? [{ relationship, other: relationship.to }] : [];
    const backward = relationship.to === at ? [{ relationship, other: relationship.from }] : [];
    return [...(inbound && !outbound ? [] : forward), ...(outbound && !inbound ? [] : backward)].filter(({ other }) => reads(cypher, variable, other));
  });
}

function degreePreview(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const anchor = bound(graph, call.cypher, 'n', call.parameters['stableId']);
  if (anchor === undefined) return rowsOf([]);
  const counts = [...call.cypher.matchAll(/MATCH \(n\)(<?)-\[:`([^`]+)`\]-(>?)\(m\).*?count\(\*\) AS (c\d+)/g)].map((match) => [match[4] ?? '', around(graph, call.cypher, anchor, match[2] ?? '', match[1] === '<', match[3] === '>', 'm').length] as const);
  return rowsOf([Object.fromEntries(counts)]);
}

/** The count of each type and direction the cheap statement reads, which holds no condition: it is sent only when nothing is hidden. */
function cheapPreview(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const anchor = bound(graph, call.cypher, 'n', call.parameters['stableId']);
  if (anchor === undefined) return rowsOf([]);
  const counts = [...call.cypher.matchAll(/COUNT \{ \(n\)(<?)-\[:`([^`]+)`\]-(>?)\(\) \} AS (c\d+)/g)].map((match) => [match[4] ?? '', around(graph, call.cypher, anchor, match[2] ?? '', match[1] === '<', match[3] === '>', 'm').length] as const);
  return rowsOf([Object.fromEntries(counts)]);
}

/** The ends of one aggregate: a member of the anchor's relationships of the type that ends at the other. */
function aggregateEnds(call: ExecuteCall, graph: Graph): { readonly a: StoredNode; readonly b: StoredNode; readonly members: number } | undefined {
  const [from, to] = references(call.parameters['ends']);
  const [a, b] = [bound(graph, call.cypher, 'a', from?.stableId), bound(graph, call.cypher, 'b', to?.stableId)];
  const type = /\[r:`([^`]+)`\]/.exec(call.cypher)?.[1];
  if (a === undefined || b === undefined) return undefined;
  const members = graph.relationships.filter((each) => each.type === type && each.from === a && each.to === b).length;
  return members === 0 ? undefined : { a, b, members };
}

function expandPage(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const anchor = bound(graph, call.cypher, 'a', call.parameters['stableId']);
  if (anchor === undefined) return rowsOf([]);
  const rows = call.cypher.split('UNION ALL').flatMap((branch) => {
    const match = /MATCH \(a\)(<?)-\[r:`([^`]+)`\]-(>?)\(m:`([^`]+)`\)/.exec(branch);
    if (match === null) return [];
    const [, inbound, type = '', , label = ''] = match;
    const aggregate = branch.includes('3 AS phase');
    const id = /r\.`([^`]+)`/.exec(branch)?.[1];
    const dir = inbound === '<' ? 'in' : 'out';
    return around(graph, call.cypher, anchor, type, inbound === '<', inbound !== '<', 'm')
      .filter(({ relationship, other }) => labelsOf(other).includes(label) && aggregate === (id === undefined || relationship.properties[id] === undefined))
      .map(({ relationship, other }) => ({
        a: plain(anchor), phase: aggregate ? 3 : 2, tk: null, ts: null, id: aggregate ? other.properties['id'] : relationship.properties[id ?? ''], rtype: type, dir,
        ntype: aggregate ? call.parameters['neighborType'] : null, flag: aggregate ? 'no-stable-id' : null, members: aggregate ? 1 : null, first: null, rel: aggregate ? null : plainOf(relationship), m: plain(other),
      }));
  });
  return rowsOf(rows.length > 0 ? rows : [{ a: plain(anchor), phase: null, tk: null, ts: null, id: null, rtype: null, dir: null, ntype: null, flag: null, members: null, first: null, rel: null, m: null }]);
}

/** The relationships the count reads: those of the types of its statement at the anchor whose other end it may read, each once. */
function expandCount(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const anchor = bound(graph, call.cypher, 'a', call.parameters['stableId']);
  if (anchor === undefined) return rowsOf([]);
  const found = new Set([...call.cypher.matchAll(/MATCH \(a\)(<?)-\[r:`([^`]+)`\]-(>?)\(m:`([^`]+)`\)/g)].flatMap((match) => around(graph, call.cypher, anchor, match[2] ?? '', match[1] === '<', match[1] !== '<', 'm').filter(({ other }) => labelsOf(other).includes(match[4] ?? '')).map(({ relationship }) => relationship)));
  return rowsOf([{ total: found.size }]);
}

function derivedRun(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const anchor = bound(graph, call.cypher, 'a', call.parameters['stableId']);
  if (anchor === undefined) return rowsOf([]);
  const steps = ruleSteps(call.cypher);
  const refused = refusedOnPaths(call.cypher);
  // an end is kept only when every one of its supports, read with no condition, may be read
  const supported = (end: StoredNode): boolean => !walk(graph, '', anchor, steps).some((found) => endOf(found) === end && crosses(found, refused));
  return rowsOf(byEnd(walk(graph, call.cypher, anchor, steps)).filter((found) => supported(endOf(found))).map((found) => ({ p: pathOf(found) })));
}

function derivedSupport(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const [from, to] = references(call.parameters['ends']);
  const [a, b] = [bound(graph, call.cypher, 'a', from?.stableId), bound(graph, call.cypher, 'b', to?.stableId)];
  if (a === undefined || b === undefined) return rowsOf([]);
  const supports = walk(graph, call.cypher, a, ruleSteps(call.cypher)).filter((found) => endOf(found) === b);
  const refused = refusedOnPaths(call.cypher);
  return rowsOf(supports.some((found) => crosses(found, refused)) ? [] : supports.map((found) => ({ p: pathOf(found) })));
}

function entityRead(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const node = bound(graph, call.cypher, 'n', call.parameters['stableId']);
  return rowsOf(node === undefined ? [] : [{ n: plain(node) }]);
}

function entitiesRead(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  return rowsOf(references(call.parameters['refs']).flatMap(({ stableId }, i) => {
    const node = bound(graph, call.cypher, 'n', stableId);
    return node === undefined ? [] : [{ i, n: plain(node), dup: false }];
  }));
}

/** The one relationship of a type between two labels with this stable ID, as `edge-load` and each branch of `edge-load-many` read it. */
function edgeOf(graph: Graph, cypher: string, stableId: unknown): { readonly r: unknown; readonly a: unknown; readonly b: unknown } | undefined {
  const match = /MATCH \(a:`([^`]+)`\)-\[r:`([^`]+)`\]->\(b:`([^`]+)`\) USING INDEX SEEK r:`[^`]+`\(`([^`]+)`\)/.exec(cypher);
  const [from, type, to, property] = [match?.[1] ?? '', match?.[2] ?? '', match?.[3] ?? '', match?.[4] ?? ''];
  const found = graph.relationships.find((each) => each.type === type && each.properties[property] === stableId && labelsOf(each.from).includes(from) && labelsOf(each.to).includes(to) && reads(cypher, 'a', each.from) && reads(cypher, 'b', each.to));
  return found === undefined ? undefined : { r: plainOf(found), a: plain(found.from), b: plain(found.to) };
}

function edgeRead(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const edge = edgeOf(graph, call.cypher, call.parameters['stableId']);
  return rowsOf(edge === undefined ? [] : [{ ...edge }]);
}

function edgesRead(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  return rowsOf(references(call.parameters['refs']).flatMap(({ stableId }, i) => {
    const edge = edgeOf(graph, call.cypher, stableId);
    return edge === undefined ? [] : [{ i, dup: false, ...edge }];
  }));
}

/** The nodes that share a node of the attribute with the anchor, through the one relationship type of the statement. */
function shared(call: ExecuteCall, graph: Graph): { readonly anchor: StoredNode | undefined; readonly matches: ReadonlyMap<StoredNode, readonly StoredNode[]> } {
  const anchor = bound(graph, call.cypher, 'a', call.parameters['stableId']);
  const steps = /MATCH \(a\)(?:<)?-\[[^\]]*?:`([^`]+)`\]-(?:>)?\((\w+):`([^`]+)`\)/.exec(call.cypher);
  const matches = new Map<StoredNode, StoredNode[]>();
  if (anchor !== undefined && steps !== null) {
    const [, type = '', variable = '', label = ''] = steps;
    for (const { end: attribute } of walk(graph, call.cypher, anchor, [{ types: [type], variable, label }]).flatMap((found) => found.steps)) {
      for (const other of graph.nodes) {
        const linked = graph.relationships.some((each) => each.type === type && each.from === other && each.to === attribute);
        if (linked && other !== anchor && reads(call.cypher, 'b', other)) matches.set(other, [...(matches.get(other) ?? []), attribute]);
      }
    }
  }
  return { anchor, matches };
}

function sharedRun(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const { anchor, matches } = shared(call, graph);
  if (anchor === undefined) return rowsOf([]);
  return rowsOf([...matches].map(([b, xs]) => ({ a: plain(anchor), skipped: false, bounded: false, b: plain(b), xs: xs.map(plain), ras: xs.map(() => []), rbs: xs.map(() => []), shared: xs.length, evidenceCut: false })));
}

/** The steps of a pattern or paths statement from the anchor: every `-[r:`T`]-(x:`L`)` in order. */
function patternSteps(cypher: string): readonly Step[] {
  return [...cypher.matchAll(/-\[\w*:`([^`]+)`(?:\*[^\]]*)?\](?:-|->)\((\w+):`([^`]+)`\)/g)].map((match) => ({ types: [match[1] ?? ''], variable: match[2] ?? '', label: match[3] ?? '' }));
}

function patternMatches(call: ExecuteCall, graph: Graph): { readonly anchor: StoredNode | undefined; readonly matches: readonly Found[] } {
  const anchor = bound(graph, call.cypher, 'a', call.parameters['stableId']);
  const first = patternSteps(call.cypher)[0];
  return { anchor, matches: anchor === undefined || first === undefined ? [] : byEnd(walk(graph, call.cypher, anchor, [first])) };
}

function patternRun(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const { anchor, matches } = patternMatches(call, graph);
  if (anchor === undefined) return rowsOf([]);
  return rowsOf(matches.map((found) => ({ a: plain(anchor), bounded: false, stopListed: false, heavy: [], x: plain(endOf(found)), mid: [], r1: found.steps.map((step) => plainOf(step.relationship)), hops: 1, endKey: endOf(found).properties['id'], endElement: endOf(found).elementId })));
}

/** Both ends and, when the statement's relationship types join them, the walk of at most two relationships between them. */
function pathsBetween(call: ExecuteCall, graph: Graph): { readonly a: StoredNode | undefined; readonly b: StoredNode | undefined; readonly walks: readonly Found[]; readonly degrees: readonly [number, number] } {
  const [from, to] = references(call.parameters['ends']);
  const [a, b] = [bound(graph, call.cypher, 'a', from?.stableId), bound(graph, call.cypher, 'b', to?.stableId)];
  const types = [...new Set([...call.cypher.matchAll(/-\[\w*:((?:`[^`]+`\|?)+)/g)].flatMap((match) => (match[1] ?? '').split('|').map((name) => name.replaceAll('`', ''))))];
  if (a === undefined || b === undefined) return { a, b, walks: [], degrees: [0, 0] };
  const step = (variable: string, label: string): Step => ({ types, variable, label });
  const walks = [[step('b', 'Person')], [step('m', 'Vault'), step('b', 'Person')], [step('m', 'Item'), step('b', 'Person')]].flatMap((steps) => walk(graph, call.cypher, a, steps)).filter((found) => endOf(found) === b && !crosses(found, refusedOnPaths(call.cypher)));
  const degree = (node: StoredNode): number => types.reduce((sum, type) => sum + around(graph, call.cypher, node, type, false, false, 'm').length, 0);
  return { a, b, walks, degrees: [degree(a), degree(b)] };
}

function pathsCount(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const { a, b, degrees } = pathsBetween(call, graph);
  return rowsOf(a === undefined ? [] : [{ toFound: b !== undefined, fromDegree: degrees[0], toDegree: degrees[1] }]);
}

function pathsRun(call: ExecuteCall, graph: Graph): ExecuteOutcome {
  const { a, b, walks } = pathsBetween(call, graph);
  if (a === undefined || b === undefined) return rowsOf([]);
  return rowsOf(walks.length === 0 ? [{ a: plain(a), b: plain(b), p: null }] : walks.map((found) => ({ a: plain(a), b: plain(b), p: pathOf(found) })));
}

const ANSWERS: Readonly<Record<string, (call: ExecuteCall, graph: Graph) => ExecuteOutcome>> = {
  capabilities: () => rowsOf([SERVER_ROW]),
  [PRIVILEGES_ID]: () => ({ status: 'unavailable', reason: 'refused' }),
  [SCHEMA_TOKENS_ID]: fittingSchemaAnswer,
  [STABLE_ID_DUPLICATES_ID]: fittingSchemaAnswer,
  [DEGREE_PROBE_ID]: fittingSchemaAnswer,
  [RELATED_CONTEXT_ID]: () => rowsOf([]),
  'entity-load': entityRead,
  'entity-load-many': entitiesRead,
  'edge-load': edgeRead,
  'edge-load-many': edgesRead,
  'degree-preview-bounded': degreePreview,
  'degree-preview-cheap': cheapPreview,
  'aggregate-sample': (call, graph) => {
    const found = aggregateEnds(call, graph);
    return rowsOf(found === undefined ? [] : [{ a: plain(found.a), b: plain(found.b), sample: [{}] }]);
  },
  'aggregate-summary': (call, graph) => {
    const found = aggregateEnds(call, graph);
    return rowsOf(found === undefined ? [] : [{ members: found.members, first: null, last: null }]);
  },
  'expand-neighbors': expandPage,
  'expand-count': expandCount,
  'derived-rule-run': derivedRun,
  'derived-edge-support': derivedSupport,
  'shared-attribute': sharedRun,
  'shared-attribute-count': (call, graph) => {
    const { anchor, matches } = shared(call, graph);
    return rowsOf(anchor === undefined ? [] : [{ matches: matches.size, anchorBounded: false, skipped: false }]);
  },
  pattern: patternRun,
  'pattern-count': (call, graph) => {
    const { anchor, matches } = patternMatches(call, graph);
    return rowsOf(anchor === undefined ? [] : [{ matches: matches.length, bounded: false, stopListed: false, supernodes: 0 }]);
  },
  'linked-entities': patternRun,
  'linked-entities-count': (call, graph) => {
    const { anchor, matches } = patternMatches(call, graph);
    return rowsOf(anchor === undefined ? [] : [{ matches: matches.length, frontierBounded: false, supernodeSkipped: false }]);
  },
  'shortest-paths-count': pathsCount,
  'shortest-paths': pathsRun,
};

const SEARCH_IDS = new Set(['entity-search', 'entity-related', 'relationship-evidence', 'entity-search-prefix', 'search-facets']);

/**
 * A source of two people, an item they both own and, hidden by a rule on `vault` and `KNOWS`, an item that also carries the vault's label, a vault and a relationship between the two people.
 * Holding `nothing hidden`, it is the same source without what the rule hides, to compare answers with.
 * It answers each statement as the statement reads: a node whose label the statement refuses is left out, as a server leaves it, and one it does not refuse is returned. A read it has no answer for
 * is kept in `unanswered`.
 */
export function ruledWorld(source: SourceModel, holding: 'everything' | 'nothing hidden' = 'everything'): { readonly respond: (call: ExecuteCall) => Promise<ExecuteOutcome>; readonly unanswered: ReadonlySet<string> } {
  const unanswered = new Set<string>();
  const nodes = holding === 'everything' ? EVERYTHING_HELD : EVERYTHING_HELD.filter((node) => !labelsOf(node).includes('Vault'));
  const relationships = holding === 'everything' ? EVERY_RELATIONSHIP : EVERY_RELATIONSHIP.filter(({ type, from, to }) => type !== 'KNOWS' && nodes.includes(from) && nodes.includes(to));
  const graph: Graph = { nodes, relationships };
  const search = searchModelOf(nodes, undefined, relationships);
  const respond = (call: ExecuteCall): Promise<ExecuteOutcome> => {
    if (call.templateId === SCHEMA_INDEXES_ID) return Promise.resolve(schemaAnswer(onlineIndexesOf(source)));
    if (SEARCH_IDS.has(call.templateId)) return search(call);
    const answer = ANSWERS[call.templateId];
    if (answer === undefined) unanswered.add(call.templateId);
    return Promise.resolve(answer === undefined ? rowsOf([]) : answer(call, graph));
  };
  return { respond, unanswered };
}
