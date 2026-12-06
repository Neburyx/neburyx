import { ExtensionRefusal, type AskFolder } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildPatternCatalog } from '../patterns/index.js';
import { loadAskFolder } from '../folder/load.js';
import { capabilitiesOf } from '../questions/question-routes.js';
import { makeAskFolder, removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_KEYS, fileQueryResult, heavyResult, nodeOf, offerOf, okResult, rig, type Rig } from '../testing/assistant-rig.js';
import { buildToolRegistry } from './tool-registry.js';
import { runToolStep, shownCitationsOf, type StepScope } from './tool-step.js';

afterAll(removeAskFolders);

const SOURCE = 'demo';
const PATTERN = { ...offerOf('11111111-1111-4111-8111-111111111111', 'Mine'), projection: { ...offerOf('x', 'y').projection, startingEntity: 'asked' as const } };

async function folderOf(): Promise<AskFolder> {
  const loaded = await loadAskFolder({ folder: makeAskFolder([SOURCE]), sourceIds: [SOURCE] });
  if (!loaded.ok) throw new Error('the test folder did not load');
  return loaded.folder;
}

async function setup(options: Parameters<typeof rig>[0] = {}) {
  const t = await rig({ ...options, patterns: [PATTERN] });
  const folder = await folderOf();
  const built = buildPatternCatalog({ offers: [PATTERN], cut: false });
  const registry = buildToolRegistry({ source: folder.source(SOURCE), patterns: built, viewReadable: true, templateRunnable: () => true });
  const ask = (text: string) => {
    const data = JSON.parse(text) as { tool: string; values: Record<string, string> };
    const tool = registry.find(data.tool);
    if (tool === undefined) throw new Error('the test request names no tool');
    return { tool, values: data.values };
  };
  const scope = (request = t.request(), mask = false): StepScope => ({
    request,
    capabilities: capabilitiesOf(request),
    options: { folder: () => folder, runs: () => undefined, logger: () => undefined, durable: () => request.audit },
    action: 'assistant.ask',
    sourceId: SOURCE,
    mask,
    investigationId: 'inv-1',
    viewElementKeys: VIEW_KEYS,
    ...(built === undefined ? {} : { patterns: { built, listing: { offers: [PATTERN], cut: false } } }),
  });
  return { t, ask, scope };
}
const calls = (t: Rig) => t.runs.length;

describe('a tool step through the gate', () => {
  it('starts no step for a turn that was cancelled, and reads nothing', async () => {
    const controller = new AbortController();
    const { t, ask, scope } = await setup();
    controller.abort();
    await expect(runToolStep(ask('{"tool":"byId","values":{"id":"A-1"}}'), scope(t.request(undefined, { signal: controller.signal })))).rejects.toThrow('cancelled');
    expect(calls(t)).toBe(0);
  });

  it('throws the refusal of the gate for the turn to answer, and starts nothing after it', async () => {
    const { t, ask, scope } = await setup({ runThrows: new ExtensionRefusal({ code: 'QUERY_TIMEOUT', timeoutMs: 1 }) });
    await expect(runToolStep(ask('{"tool":"byId","values":{"id":"A-1"}}'), scope())).rejects.toBeInstanceOf(ExtensionRefusal);
    expect(calls(t)).toBe(1);
  });

  it('runs a folder intent as a file query, its values only as parameters, masked as the request asks, and answers with its rows', async () => {
    const { t, ask, scope } = await setup({ run: () => ({ status: 'ok', result: fileQueryResult() }) });
    const step = await runToolStep(ask('{"tool":"byId","values":{"id":"A-1"}}'), scope(t.request(), true));
    expect(t.runs).toEqual([{ asked: { fileQuery: { intent: 'byId', values: { id: 'A-1' } } }, options: undefined, mask: true }]);
    expect(step).toMatchObject({ status: 'answered', rows: 2 });
  });

  it('runs a template intent as Ask runs it', async () => {
    const { t, ask, scope } = await setup({ run: () => ({ status: 'ok', result: okResult() }) });
    const step = await runToolStep(ask('{"tool":"shared","values":{"id":"A-1"}}'), scope());
    expect(t.runs[0]?.asked).toMatchObject({ templateId: 'shared-attribute' });
    expect(step.status).toBe('answered');
  });

  it('runs a saved pattern as Ask runs it, with its anchor as the only value', async () => {
    const { t, ask, scope } = await setup({ run: () => ({ status: 'ok', result: okResult() }) });
    const step = await runToolStep(ask('{"tool":"pat_1","values":{"anchor":"W-1"}}'), scope());
    expect(t.runs[0]?.asked).toMatchObject({ templateId: 'saved-pattern', params: { patternId: PATTERN.id, ref: { stableId: 'W-1' } } });
    expect(step.status).toBe('answered');
  });

  it('does not read further a result Ask would stop as heavy, and keeps its continue token', async () => {
    const { ask, scope } = await setup({ run: () => ({ status: 'ok', result: heavyResult() }) });
    const step = await runToolStep(ask('{"tool":"shared","values":{"id":"A-1"}}'), scope());
    expect(step.status).toBe('heavy');
    expect(step.status === 'heavy' && typeof step.answer.continueToken).toBe('string');
  });

  it('answers a read that finds nothing as Ask answers it, a refusal', async () => {
    const empty = { ...fileQueryResult() };
    const { ask, scope } = await setup({ run: () => ({ status: 'ok', result: { templateId: 'file-query', result: { ...(empty.templateId === 'file-query' ? empty.result : {}), nodes: [], edges: [] } } as never }) });
    expect((await runToolStep(ask('{"tool":"byId","values":{"id":"A-9"}}'), scope())).status).toBe('refused');
  });

  it('reads the view again through the gate from the keys, and answers with the elements it read', async () => {
    const { t, ask, scope } = await setup();
    const step = await runToolStep(ask('{"tool":"view","values":{}}'), scope(t.request(), true));
    expect(t.elementReads).toHaveLength(1);
    expect(t.elementReads[0]?.mask).toBe(true);
    expect(step).toMatchObject({ status: 'view', rows: 2 });
  });

  it('answers that there is no view when the keys are not the keys of the source, and reads nothing', async () => {
    const { t, ask, scope } = await setup();
    const none = { ...scope(), viewElementKeys: ['not a key'] };
    expect((await runToolStep(ask('{"tool":"view","values":{}}'), none)).status).toBe('no-view');
    expect(t.elementReads).toHaveLength(0);
  });

  describe('a catalog template asked for by its id', () => {
    it('runs as Ask runs a template intent, its text values only as the typed parameters of the anchor', async () => {
      const { t, ask, scope } = await setup({ run: () => ({ status: 'ok', result: okResult() }) });
      const step = await runToolStep(ask('{"tool":"degree-preview","values":{"entityType":"widget","stableId":"A-1"}}'), scope(t.request(), true));
      expect(t.runs).toEqual([{ asked: { templateId: 'degree-preview', params: { ref: { entityType: 'widget', stableId: 'A-1' } } }, options: undefined, mask: true }]);
      expect(step.status).toBe('answered');
    });

    it('places both ends of a path search and fixes what a request cannot choose', async () => {
      const { t, ask, scope } = await setup({ run: () => ({ status: 'ok', result: okResult() }) });
      await runToolStep(ask('{"tool":"shortest-paths","values":{"fromType":"widget","fromId":"A-1","toType":"Person","toId":"P-1","relType":"OWNS"}}'), scope());
      expect(t.runs[0]?.asked).toEqual({
        templateId: 'shortest-paths',
        params: { ends: [{ entityType: 'widget', stableId: 'A-1' }, { entityType: 'Person', stableId: 'P-1' }], relTypes: ['OWNS'], maxHops: 3, limit: 10 },
      });
    });

    it('does not read further a result Ask would stop as heavy, and the stop continues', async () => {
      const { ask, scope } = await setup({ run: () => ({ status: 'ok', result: heavyResult() }) });
      const step = await runToolStep(ask('{"tool":"entity","values":{"entityType":"widget","stableId":"A-1"}}'), scope());
      expect(step.status).toBe('heavy');
    });

    it('throws the refusal of the gate for an entity type the mapping does not know, after one attempt', async () => {
      const { t, ask, scope } = await setup({ runThrows: new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'unknown-entity-type' }) });
      await expect(runToolStep(ask('{"tool":"entity","values":{"entityType":"Nope","stableId":"A-1"}}'), scope())).rejects.toBeInstanceOf(ExtensionRefusal);
      expect(calls(t)).toBe(1);
    });

    it('answers as refused, with the turn going on, for an entity type the gate refuses as not fitting what the source can run', async () => {
      const { ask, scope } = await setup({ runThrows: new ExtensionRefusal({ code: 'ASK_INTENT_INVALID' }) });
      expect(await runToolStep(ask('{"tool":"entity","values":{"entityType":"Nope","stableId":"A-1"}}'), scope())).toMatchObject({ status: 'refused', refused: { cause: 'invalid-inputs' } });
    });

  });
});

describe('the elements a drafted summary cites, as the notes of the turn carry them', () => {
  const cutOf = (stableId: string, title: string) => ({ ...nodeOf(stableId, title), display: { title, type: nodeOf(stableId).display.type, truncated: { limit: 6 } } });
  const edgeOf = (from: ReturnType<typeof nodeOf>, to: ReturnType<typeof nodeOf>) => ({ ref: { sourceId: from.ref.sourceId, type: 'SENT', from: from.ref.stableId, to: to.ref.stableId, stableId: 'e-1' }, from: from.ref, to: to.ref, type: 'SENT', direction: 'out' as const, semantics: 'stored' as const, properties: [], evidenceRefs: [], qualityFlags: [] });
  const readingOf = (nodes: ReturnType<typeof nodeOf>[], edges: ReturnType<typeof edgeOf>[]) => ({ nodes, edges, unresolved: 0, omitted: false, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'coverage' }, uncounted: 0 });

  it('gives the raw cut start as the title and the ellipsis form and the limit apart, and nothing for a whole title', () => {
    const [a, b] = [cutOf('A-1', 'Ana Si'), nodeOf('A-2')];
    const shown = shownCitationsOf([{ key: 'n1', kind: 'entity', ref: a.ref }, { key: 'n2', kind: 'entity', ref: b.ref }], readingOf([a, b], []));
    expect(shown.get('n1')).toMatchObject({ title: 'Ana Si', shownTitle: 'Ana Si…', titleCut: { limit: 6 } });
    expect(shown.get('n2')).toEqual({ kind: 'entity', ref: b.ref, title: b.display.title, type: b.display.type });
  });

  it('writes each cut end of a relationship with its ellipsis, and counts an end the reading does not list as no evidence of a cut', () => {
    const [a, b, c] = [cutOf('A-1', 'Ana Si'), cutOf('A-2', 'Bo Li'), nodeOf('A-3')];
    const both = shownCitationsOf([{ key: 'n1', kind: 'relationship', ref: edgeOf(a, b).ref }], readingOf([a, b], [edgeOf(a, b)]));
    expect(both.get('n1')).toMatchObject({ title: 'Ana Si → Bo Li', shownTitle: 'Ana Si… → Bo Li…', titleCut: { limit: 6 } });
    const missing = shownCitationsOf([{ key: 'n1', kind: 'relationship', ref: edgeOf(a, c).ref }], readingOf([a], [edgeOf(a, c)]));
    expect(missing.get('n1')).toMatchObject({ shownTitle: `Ana Si… → ${c.ref.stableId}`, titleCut: { limit: 6 } });
    const none = shownCitationsOf([{ key: 'n1', kind: 'relationship', ref: edgeOf(c, c).ref }], readingOf([c], [edgeOf(c, c)]));
    expect(none.get('n1')).not.toHaveProperty('titleCut');
    expect(none.get('n1')).not.toHaveProperty('shownTitle');
  });
});
