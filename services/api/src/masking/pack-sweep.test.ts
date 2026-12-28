import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { SEARCH_EXACT_ID } from '../gate/templates/search-exact.js';
import { SEARCH_FACETS_ID } from '../gate/templates/search-facets.js';
import { SEARCH_PREFIX_ID } from '../gate/templates/search-prefix.js';
import { SEARCH_RELATED_ID } from '../gate/templates/search-related.js';
import { parseMapping } from '../mapping/load.js';
import type { EntityModel, MappingModel, SourceModel } from '../mapping/model.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { startFuzzRig } from '../testing/fuzz-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { sentinelOf, sentinelsIn } from '../testing/masking-sweep.js';
import { plainRelationship } from '../testing/normalize-fixtures.js';
import { searchModelOf, type StoredNode } from '../testing/search-fixtures.js';
import { SECOND_MAPPING } from '../testing/second-mapping.js';

/** The mappings the product ships, swept as they are: every name below comes from the file, so a new pack or a new marked field joins the sweep by itself. */
const PACKS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'domain-packs');
const PACKS = readdirSync(PACKS_ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
const MAPPINGS = [...PACKS.map((pack) => ({ name: `the mapping of the ${pack} pack`, mapping: parseMapping(readFileSync(join(PACKS_ROOT, pack, 'neburyx.yaml'), 'utf8'), 'neburyx.yaml') })), { name: 'a mapping of no pack', mapping: SECOND_MAPPING }];

const SEARCHES: ReadonlySet<string> = new Set([SEARCH_EXACT_ID, SEARCH_PREFIX_ID, SEARCH_FACETS_ID, SEARCH_RELATED_ID]);

const idOf = (entity: EntityModel): string => `${entity.type}-1`;

/** The marked fields of a source, each with a value of its own, by entity type and property. */
function sentinelsOf(source: SourceModel): ReadonlyMap<string, Readonly<Record<string, string>>> {
  let n = 0;
  return new Map(source.entities.map((entity) => [entity.type, Object.fromEntries(entity.pii.map((property) => [property, sentinelOf(entity.piiClasses?.[property] ?? 'text', n++)]))]));
}

const valuesOf = (sentinels: ReadonlyMap<string, Readonly<Record<string, string>>>): readonly string[] => [...sentinels.values()].flatMap((fields) => Object.values(fields));

/** One node of each mapped type, holding in every property the mapping marks the value of that field. */
const nodeOf =
  (sentinels: ReadonlyMap<string, Readonly<Record<string, string>>>) =>
  (entity: EntityModel, index: number): StoredNode => ({
    elementId: `4:p:${index}`,
    label: entity.label,
    properties: { [entity.stableId]: idOf(entity), ...sentinels.get(entity.type) },
  });

const asPlain = (node: StoredNode) => plainNode([node.label], node.properties, node.elementId);

function sourceAnswers(source: SourceModel, anchorType: () => string): (call: ExecuteCall) => Promise<ExecuteOutcome> {
  const nodes = source.entities.map(nodeOf(sentinelsOf(source)));
  const ofType = (type: unknown): StoredNode => {
    const node = nodes[source.entities.findIndex((entity) => entity.type === type)];
    if (node === undefined) throw new Error('a type the mapping does not name was read');
    return node;
  };
  const ofStatement = (cypher: string): StoredNode | undefined => nodes.find((node) => cypher.includes(`\`${node.label}\``));
  const search = searchModelOf(nodes);
  const rows = (found: readonly Record<string, unknown>[]): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: found });
  return (call) => {
    if (SEARCHES.has(call.templateId)) return search(call);
    const node = ofStatement(call.cypher);
    if (call.templateId === 'entity-load') return rows(node === undefined ? [] : [{ n: asPlain(node), id: 'p' }]);
    if (call.templateId === 'entity-load-many') {
      const refs = call.parameters['refs'];
      return rows(node === undefined || !Array.isArray(refs) ? [] : refs.map((_ref, i) => ({ i, dup: false, n: asPlain(node), id: 'p' })));
    }
    if (!call.templateId.startsWith('expand')) return rows([]);
    const neighbor = ofType(call.parameters['neighborType']);
    const anchor = ofType(anchorType());
    const relationship = source.relationships.find((each) => [each.from, each.to].includes(anchorType()) && [each.from, each.to].includes(String(call.parameters['neighborType'])));
    if (relationship === undefined) return rows([]);
    const [from, to] = relationship.from === anchorType() ? [anchor, neighbor] : [neighbor, anchor];
    const id = 'r-1';
    const rel = plainRelationship(relationship.type, from, to, relationship.stableId === undefined ? {} : { [relationship.stableId]: id }, 'rel-1');
    return rows([{ a: asPlain(anchor), m: asPlain(neighbor), rel, phase: 2, ts: null, id, rtype: relationship.type, dir: relationship.from === anchorType() ? 'out' : 'in', ntype: null, flag: null, members: null, first: null }]);
  };
}

interface Read {
  readonly name: string;
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly body?: Readonly<Record<string, unknown>>;
  /** The type the read starts from, for an expansion. */
  readonly anchor?: string;
  /** The type whose marked fields the answer shows. */
  readonly shows: string;
}

/** The reads that show an entity of a type with a marked field: by path, by reference, by search, by a list of references and as the neighbor of an expansion. */
function readsOf(source: SourceModel): readonly Read[] {
  return source.entities
    .filter((entity) => entity.pii.length > 0)
    .flatMap((entity) => {
      const ref = { entityType: entity.type, stableId: idOf(entity) };
      const near = source.relationships.find((relationship) => relationship.from === entity.type || relationship.to === entity.type);
      const anchor = source.entities.find((each) => each.type === (near?.from === entity.type ? near.to : near?.from));
      const shows = entity.type;
      return [
        { name: `${entity.type} by path`, shows, method: 'GET' as const, url: `/v1/entities/${source.id}/${entity.type}/${idOf(entity)}` },
        { name: `${entity.type} by reference`, shows, method: 'POST' as const, url: '/v1/entities/lookup', body: { sourceId: source.id, ref } },
        ...(entity.search.length === 0 ? [] : [{ name: `${entity.type} by search`, shows, method: 'POST' as const, url: '/v1/search/entities', body: { sourceId: source.id, text: idOf(entity) } }]),
        { name: `${entity.type} by a list of references`, shows, method: 'POST' as const, url: '/v1/graph/read-refs', body: { sourceId: source.id, entities: [{ sourceId: source.id, ...ref }], edges: [] } },
        ...(anchor === undefined ? [] : [{ name: `${entity.type} as a neighbor`, shows, method: 'POST' as const, url: '/v1/graph/expand', body: { sourceId: source.id, ref: { entityType: anchor.type, stableId: idOf(anchor) }, neighborTypes: [entity.type] }, anchor: anchor.type }]),
      ];
    });
}

async function sweep(mapping: MappingModel, role: 'investigator' | 'viewer', policy: PolicyProvider) {
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const person: Principal = { ...LOCAL_PRINCIPAL, role, grantsVersion: 1, grants: [{ sourceId: source.id, viewSensitive: false }] };
  let anchor = '';
  const logs: string[] = [];
  const rig = await startFuzzRig({ mapping, seams: { policy, principals: { resolve: () => Promise.resolve(person) } }, logLines: logs, respond: sourceAnswers(source, () => anchor) });
  const sentinels = sentinelsOf(source);
  const answers: { readonly name: string; readonly status: number; readonly body: string; readonly shown: readonly string[] }[] = [];
  for (const read of readsOf(source)) {
    anchor = read.anchor ?? '';
    for (const mask of [undefined, false, true]) {
      const response =
        read.method === 'GET'
          ? await rig.app.inject({ method: 'GET', url: mask === undefined ? read.url : `${read.url}?mask=${String(mask)}` })
          : await rig.app.inject({ method: 'POST', url: read.url, payload: JSON.stringify({ ...read.body, ...(mask === undefined ? {} : { mask }) }), headers: { 'content-type': 'application/json' } });
      answers.push({ name: `${read.name}, mask ${String(mask)}`, status: response.statusCode, body: response.body, shown: Object.values(sentinels.get(read.shows) ?? {}) });
    }
  }
  return { answers, logs, every: valuesOf(sentinels) };
}

describe.each(MAPPINGS)('$name, for a person the policy masks', ({ mapping }) => {
  it.each(['investigator', 'viewer'] as const)('shows the %s every entity with a marked field, and no marked value', async (role) => {
    const { answers, logs, every } = await sweep(mapping, role, createRolePolicy());
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.filter((answer) => answer.status !== 200).map((answer) => `${answer.name}: ${answer.status}`)).toEqual([]);
    expect(answers.filter((answer) => !answer.body.includes('•')).map((answer) => answer.name)).toEqual([]);
    expect(new Set(every).size).toBe(every.length);
    expect([...answers.flatMap((answer) => sentinelsIn(answer.name, answer.body, every)), ...sentinelsIn('the log', logs.join(''), every)]).toEqual([]);
  });

  it('would show the values with the floor off, so the sweep of this mapping can fail', async () => {
    const { answers } = await sweep(mapping, 'investigator', maskingPolicy(() => false));
    const unmasked = answers.filter((answer) => answer.name.endsWith('mask false'));
    expect(unmasked.flatMap((answer) => answer.shown.filter((value) => sentinelsIn(answer.name, answer.body, [value]).length === 0).map((value) => `${answer.name} lacks ${value}`))).toEqual([]);
  });
});
