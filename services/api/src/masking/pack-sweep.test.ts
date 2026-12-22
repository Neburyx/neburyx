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
import type { EntityModel, SourceModel } from '../mapping/model.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { startFuzzRig } from '../testing/fuzz-rig.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { SENTINEL_BY_CLASS, sentinelsIn } from '../testing/masking-sweep.js';
import { plainRelationship } from '../testing/normalize-fixtures.js';
import { searchModelOf, type StoredNode } from '../testing/search-fixtures.js';

/** The mappings the product ships, swept as they are: every name below comes from the file, so a new pack or a new marked field joins the sweep by itself. */
const PACKS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'domain-packs');
const PACKS = readdirSync(PACKS_ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);

const SEARCHES: ReadonlySet<string> = new Set([SEARCH_EXACT_ID, SEARCH_PREFIX_ID, SEARCH_FACETS_ID, SEARCH_RELATED_ID]);

function mappingOf(pack: string) {
  const mapping = parseMapping(readFileSync(join(PACKS_ROOT, pack, 'neburyx.yaml'), 'utf8'), 'neburyx.yaml');
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the pack maps no source');
  return { mapping, source };
}

const idOf = (entity: EntityModel): string => `${entity.type}-1`;

/** One node of each mapped type, holding a sentinel in every property the mapping marks. */
const nodeOf = (entity: EntityModel, index: number): StoredNode => ({
  elementId: `4:p:${index}`,
  label: entity.label,
  properties: { [entity.stableId]: idOf(entity), ...Object.fromEntries(entity.pii.map((property) => [property, SENTINEL_BY_CLASS[entity.piiClasses?.[property] ?? 'text'] ?? ''])) },
});

const asPlain = (node: StoredNode) => plainNode([node.label], node.properties, node.elementId);

function sourceAnswers(source: SourceModel, anchorType: () => string): (call: ExecuteCall) => Promise<ExecuteOutcome> {
  const nodes = source.entities.map(nodeOf);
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
}

/** The reads that show an entity of a type with a marked field: by path, by reference, by search, by a list of references and as the neighbor of an expansion. */
function readsOf(source: SourceModel): readonly Read[] {
  return source.entities
    .filter((entity) => entity.pii.length > 0)
    .flatMap((entity) => {
      const ref = { entityType: entity.type, stableId: idOf(entity) };
      const near = source.relationships.find((relationship) => relationship.from === entity.type || relationship.to === entity.type);
      const anchor = source.entities.find((each) => each.type === (near?.from === entity.type ? near.to : near?.from));
      return [
        { name: `${entity.type} by path`, method: 'GET' as const, url: `/v1/entities/${source.id}/${entity.type}/${idOf(entity)}` },
        { name: `${entity.type} by reference`, method: 'POST' as const, url: '/v1/entities/lookup', body: { sourceId: source.id, ref } },
        ...(entity.search.length === 0 ? [] : [{ name: `${entity.type} by search`, method: 'POST' as const, url: '/v1/search/entities', body: { sourceId: source.id, text: idOf(entity) } }]),
        { name: `${entity.type} by a list of references`, method: 'POST' as const, url: '/v1/graph/read-refs', body: { sourceId: source.id, entities: [{ sourceId: source.id, ...ref }], edges: [] } },
        ...(anchor === undefined ? [] : [{ name: `${entity.type} as a neighbor`, method: 'POST' as const, url: '/v1/graph/expand', body: { sourceId: source.id, ref: { entityType: anchor.type, stableId: idOf(anchor) }, neighborTypes: [entity.type] }, anchor: anchor.type }]),
      ];
    });
}

async function sweep(pack: string, role: 'investigator' | 'viewer', policy: PolicyProvider) {
  const { mapping, source } = mappingOf(pack);
  const person: Principal = { ...LOCAL_PRINCIPAL, role, grantsVersion: 1, grants: [{ sourceId: source.id, viewSensitive: false }] };
  let anchor = '';
  const logs: string[] = [];
  const rig = await startFuzzRig({ mapping, seams: { policy, principals: { resolve: () => Promise.resolve(person) } }, logLines: logs, respond: sourceAnswers(source, () => anchor) });
  const answers: { readonly name: string; readonly status: number; readonly body: string }[] = [];
  for (const read of readsOf(source)) {
    anchor = read.anchor ?? '';
    for (const mask of [undefined, false, true]) {
      const response =
        read.method === 'GET'
          ? await rig.app.inject({ method: 'GET', url: mask === undefined ? read.url : `${read.url}?mask=${String(mask)}` })
          : await rig.app.inject({ method: 'POST', url: read.url, payload: JSON.stringify({ ...read.body, ...(mask === undefined ? {} : { mask }) }), headers: { 'content-type': 'application/json' } });
      answers.push({ name: `${read.name}, mask ${String(mask)}`, status: response.statusCode, body: response.body });
    }
  }
  return { answers, logs };
}

describe.each(PACKS)('the mapping of the %s pack, for a person the policy masks', (pack) => {
  it.each(['investigator', 'viewer'] as const)('shows the %s every entity with a marked field, and no marked value', async (role) => {
    const { answers, logs } = await sweep(pack, role, createRolePolicy());
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.filter((answer) => answer.status !== 200).map((answer) => `${answer.name}: ${answer.status}`)).toEqual([]);
    expect(answers.filter((answer) => !answer.body.includes('•')).map((answer) => answer.name)).toEqual([]);
    expect([...answers.flatMap((answer) => sentinelsIn(answer.name, answer.body)), ...sentinelsIn('the log', logs.join(''))]).toEqual([]);
  });

  it('would show the values with the floor off, so the sweep of this mapping can fail', async () => {
    const { answers } = await sweep(pack, 'investigator', maskingPolicy(() => false));
    const shown = answers.filter((answer) => answer.name.endsWith('mask false'));
    expect(shown.filter((answer) => sentinelsIn(answer.name, answer.body).length === 0).map((answer) => answer.name)).toEqual([]);
  });
});
