import { describe, expect, it } from 'vitest';
import type { AuditEvent } from '../seams/seams.js';
import { RELATED_ENTITIES, postSearch, searchMappingOf, startSearchApp } from '../testing/search-app.js';

const body = { sourceId: 'demo', text: 'W-001' };

/** A read audit that stores every event but the ones of one action, which it refuses. */
function refusing(action: string) {
  const stored: string[] = [];
  const refused: string[] = [];
  return { stored, refused, readAudit: { record: (event: AuditEvent) => (event.action === action ? (refused.push(event.action), Promise.reject(new Error('down'))) : Promise.resolve(void stored.push(event.action))) } };
}

describe('a search whose sibling read cannot have its event stored', () => {
  it.each(['entity.search', 'entity.search_related', 'entity.search_facets', 'entity.search_context'])('is refused whole with AUDIT_UNAVAILABLE and no data when the event of %s cannot be stored, though the others were', async (action) => {
    const sink = refusing(action);
    const { app } = await startSearchApp({ mapping: searchMappingOf({ entities: RELATED_ENTITIES }), readAudit: sink.readAudit });
    const response = await postSearch(app, body);
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toMatchObject({ code: 'AUDIT_UNAVAILABLE', retryable: true });
    expect(response.body).not.toMatch(/W-001|facets|exact|related|nodes/);
    expect(sink.refused).toContain(action);
    await app.close();
  });

  it('is answered whole when every event is stored', async () => {
    const sink = refusing('no-such-action');
    const { app } = await startSearchApp({ mapping: searchMappingOf({ entities: RELATED_ENTITIES }), readAudit: sink.readAudit });
    const response = await postSearch(app, body);
    expect(response.statusCode).toBe(200);
    expect(sink.stored).toEqual(expect.arrayContaining(['entity.search', 'entity.search_related', 'entity.search_facets', 'entity.search_context']));
    await app.close();
  });
});
