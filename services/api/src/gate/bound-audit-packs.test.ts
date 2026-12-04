import { describe, expect, it } from 'vitest';
import { isKeyed, type SourceModel } from '../mapping/model.js';
import { entityProjection } from '../mapping/projection.js';
import type { AuditEvent } from '../seams/seams.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { gateRequest, harness, TestExecutor } from '../testing/gate.js';
import { PACKS, packSource } from '../testing/pack-fixtures.js';
import { onlineIndexesOf } from '../testing/search-fixtures.js';
import { allowlistFromMapping } from './allowlist.js';
import { budgetsFrom } from './assemble.js';
import { createTemplateCatalog } from './catalog.js';
import { normalizeModelOf } from './normalize/model.js';
import { ENTITY_LOAD_ID, entityLoadTemplate } from './templates/entity-load.js';

/**
 * A read that cuts values, over the mapping of each pack: every projected property of every entity type that is not keyed holds a value of its own longer than the bound. Every log line, error and audit
 * field of the read, served or refused for its event, holds counts and labels only: no part of a value.
 */
const BOUND = 24;
const marker = (type: string, property: string): string => `src${type}${property}`.replace(/[^A-Za-z0-9]/g, '').slice(0, 20).padEnd(20, 'q');
const valueOf = (type: string, property: string): string => `${marker(type, property)}${'z'.repeat(BOUND * 2)}`;

function readsOf(source: SourceModel) {
  return source.entities.filter((entity) => !isKeyed(entity)).map((entity) => {
    const properties = Object.fromEntries(entityProjection(entity).map((property) => [property, property === entity.stableId ? 'K-1' : valueOf(entity.type, property)]));
    return { entity, node: plainNode([entity.label], properties), markers: entityProjection(entity).filter((property) => property !== entity.stableId).map((property) => marker(entity.type, property)) };
  });
}

async function readOnce(source: SourceModel, read: ReturnType<typeof readsOf>[number], refuse: boolean) {
  const events: AuditEvent[] = [];
  const record = (event: AuditEvent) => (refuse ? Promise.reject(new Error(JSON.stringify(event))) : (events.push(event), Promise.resolve()));
  const parts = harness({
    catalog: createTemplateCatalog({ templates: [entityLoadTemplate] }),
    executor: new TestExecutor(() => Promise.resolve(entityRows(read.node))),
    budgetsFor: () => ({ ...budgetsFrom(source), maxValueBytes: BOUND }),
    modelFor: () => normalizeModelOf(source),
    allowlistFor: () => allowlistFromMapping(source),
    seams: { audit: { record }, readAudit: { record } },
  });
  const indexes = { sourceId: source.id, entries: onlineIndexesOf(source).map((row) => ({ ...row })) };
  const outcome = await parts.gate.run(gateRequest({ sourceId: source.id, templateId: ENTITY_LOAD_ID, params: { entityType: read.entity.type, stableId: 'K-1' }, limit: 1, indexes })).then(
    (page) => ({ page, error: undefined }),
    (error: unknown) => ({ page: undefined, error }),
  );
  return { ...outcome, events, logs: parts.logs };
}

describe.each(PACKS)('a truncating read over the %s pack', (pack) => {
  const source = packSource(pack);
  const reads = readsOf(source);

  it('has entity types with values to cut', () => {
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.some((read) => read.markers.length > 0)).toBe(true);
  });

  it.each(reads.map((read) => [read.entity.type, read] as const))('%s: the event, the log lines and the error hold counts and labels, never a value, served or refused', async (_type, read) => {
    const served = await readOnce(source, read, false);
    expect(served.error).toBeUndefined();
    if (read.markers.length > 0) expect(read.markers.some((found) => JSON.stringify(served.page).includes(found))).toBe(true);
    const [event] = served.events;
    if (read.markers.length > 0) expect(event?.detail).toEqual({ cut: { values: expect.any(Number), limit: BOUND } });
    const refused = await readOnce(source, read, true);
    expect(refused.error).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    expect(refused.page).toBeUndefined();
    const said = JSON.stringify([served.events, served.logs, refused.logs, refused.error, String(refused.error)]);
    for (const found of read.markers) expect(said, found).not.toContain(found);
  });
});
