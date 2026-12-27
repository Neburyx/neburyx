import { rmSync } from 'node:fs';
import type { CaseSummarizer, SummaryResponse } from '@neburyx/contracts';
import { createSummaryRoute, guardAiRouteGroup } from '@neburyx/ee-ask';
import { afterAll, describe, expect, it } from 'vitest';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const draft: SummaryResponse = { status: 'unsupported', removedCount: 0, coverage: { retrieval: '2 shown', summary: 'No sentence was kept.' }, sent: 'two widgets', model: 'm', calls: 1 };
const KEY = 'a-key-of-sixteen-characters';

async function rigOf(answer: SummaryResponse = draft) {
  const after = { gone: new Set<string>(), calls: 0 };
  const summarizer: CaseSummarizer = {
    maxElements: 2,
    availability: () => ({ available: true }),
    summarize: async () => {
      after.calls += 1;
      return answer;
    },
  };
  const rig = await startExportRig({
    extension: { name: 'summary', routeGroups: [guardAiRouteGroup({ routes: [createSummaryRoute()] })] },
    previewOn: true,
    caseSummarizer: summarizer,
    policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }),
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']) }),
    widgets: (id) => !after.gone.has(id),
  });
  const investigation = await rig.open();
  const ask = (ids: readonly string[] = ['W-1', 'W-2']) =>
    rig.app.inject({ method: 'POST', url: '/v1/summary', headers: { 'idempotency-key': KEY }, payload: { investigationId: investigation.id, sourceId: 'demo', entities: ids.map((id) => el('widget', id)) } });
  return { rig, after, ask };
}

describe('a repeated summary request of a person a type is hidden from', () => {
  it('is given the draft again, with no new call, while everything the request names comes back', async () => {
    const { rig, after, ask } = await rigOf();
    const first = await ask();
    expect(first.statusCode, first.body).toBe(200);
    const repeat = await ask();
    expect(repeat.statusCode, repeat.body).toBe(200);
    expect(repeat.headers['idempotent-replay']).toBe('true');
    expect(repeat.json()).toEqual(first.json());
    expect(after.calls).toBe(1);
    await rig.stop();
  });

  it('is CONFLICT once something the request names is gone', async () => {
    const { rig, after, ask } = await rigOf();
    expect((await ask()).statusCode).toBe(200);
    after.gone.add('W-2');
    const repeat = await ask();
    expect({ status: repeat.statusCode, body: repeat.json() }).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT' } } });
    expect(repeat.body).not.toContain('two widgets');
    await rig.stop();
  });

  it('is given again, with nothing read, the answer that the request names too much', async () => {
    const { rig, ask } = await rigOf();
    const first = await ask(['W-1', 'W-2', 'W-3']);
    expect(first.json()).toMatchObject({ status: 'tooLarge', limit: 'elements' });
    const reads = rig.executor.calls.length;
    const repeat = await ask(['W-1', 'W-2', 'W-3']);
    expect(repeat.headers['idempotent-replay']).toBe('true');
    expect(rig.executor.calls.length).toBe(reads);
    await rig.stop();
  });
});
