import type { GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { AppError } from '../errors.js';
import { createSourceAccess } from '../investigations/source-access.js';
import { parseMapping } from '../mapping/load.js';
import { deriveReferenceKeys } from '../reference/keys.js';
import { makeToken } from '../reference/token.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent } from '../seams/seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { createSourceLinkService } from './source-link-service.js';

const keys = deriveReferenceKeys(Buffer.alloc(32, 3));
const mapping = parseMapping(
  fileOf(baseSource({ id: 'demo', entities: [{ type: 'person', label: 'Person', stable_id: 'idNo', pii: [{ property: 'idNo', class: 'text' }], link: 'https://records.example.test/p/{idNo}', link_carries_value: true }], relationships: [] })),
  'neburyx.yaml',
);

const nodeWith = (token: string, masked: boolean): GraphNode => ({
  ref: { sourceId: 'demo', entityType: 'person', stableId: token },
  display: { title: 'Person', type: 'person' },
  properties: [{ key: 'idNo', value: masked ? '••••' : 'ID-1', dataClass: 'text', masked }],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});

function noEdgeRead(): never {
  throw new Error('no edge read here');
}

async function open(node: GraphNode, mask = false, value = 'ID-1', hidden: readonly string[] = []) {
  const events: AuditEvent[] = [];
  const reads: unknown[] = [];
  const defaults = communitySeams();
  const principal = (await memoryAppStore().localPrincipal());
  const service = createSourceLinkService({
    access: createSourceAccess({ durableAudit: defaults.audit, mapping, seams: { ...defaults, policy: restrictingPolicy({ [principal.id]: { entityTypes: hidden } }) }, declaredTypesOf: () => ({ entityTypes: new Set(['person']), relationshipTypes: new Set<string>() }), logger: { warn: () => undefined } }),
    mapping,
    entities: { read: () => (reads.push(1), Promise.resolve(node)) },
    edges: { read: noEdgeRead },
    audit: { record: (event) => Promise.resolve(void events.push(event)) },
    references: keys,
    logger: { warn: () => undefined },
  });
  const token = makeToken(keys, { sourceId: 'demo', entityType: 'person' }, value);
  return { events, reads, result: service.open({ traceId: 'tr-1', principal, link: { form: 'entity', ref: { sourceId: 'demo', entityType: 'person', stableId: token } }, mask, headers: {} }) };
}

describe('the source link of a keyed type', () => {
  it('builds the address from the value read from the token when the gate returned the value', async () => {
    const token = makeToken(keys, { sourceId: 'demo', entityType: 'person' }, 'ID-1');
    const { result, events } = await open(nodeWith(token, false));
    expect(await result).toBe('https://records.example.test/p/ID-1');
    expect(events.map((event) => event.result)).toEqual(['success']);
  });

  it('refuses the link of a type that is hidden from the person as one the view does not declare, and reads nothing', async () => {
    const token = makeToken(keys, { sourceId: 'demo', entityType: 'person' }, 'ID-1');
    const { result, events, reads } = await open(nodeWith(token, false), false, 'ID-1', ['person']);
    await expect(result).rejects.toMatchObject({ code: 'NOT_FOUND', details: undefined });
    expect(events.map((event) => event.result)).toEqual(['denied']);
    expect(reads).toEqual([]);
  });

  it('gives no link from a stable ID the gate returned masked', async () => {
    const token = makeToken(keys, { sourceId: 'demo', entityType: 'person' }, 'ID-1');
    const { result } = await open(nodeWith(token, true));
    expect(await result.then(() => 'linked', () => 'refused')).toBe('refused');
  });

  it('gives no link of a type that is hidden from the person, and reads nothing for it', async () => {
    const token = makeToken(keys, { sourceId: 'demo', entityType: 'person' }, 'ID-1');
    const { result, reads } = await open(nodeWith(token, false), false, 'ID-1', ['person']);
    expect(await result.then(() => 'linked', () => 'refused')).toBe('refused');
    expect(reads).toEqual([]);
  });

  it('refuses with NOT_FOUND, and audits refused, when the gate returned the stable ID masked although the request was not masked', async () => {
    const token = makeToken(keys, { sourceId: 'demo', entityType: 'person' }, 'ID-1');
    const { result, events } = await open(nodeWith(token, true));
    await expect(result).rejects.toEqual(new AppError('NOT_FOUND'));
    expect(events.map((event) => event.result)).toEqual(['refused']);
  });

});
