import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionRequest, SummaryReading } from '@neburyx/contracts';
import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { agentSystemOf, agentUserOf, answerToolSpecOf, productToolSpecOf, readResultOf } from './assistant/agent-turn.js';
import { routerInstructionsOf, routerValuesOf } from './assistant/router.js';
import { selectedSectionOf } from './assistant/selected-section.js';
import { assembleResults, typeNamesOf } from './assistant/tool-answer.js';
import { tellableDescriptions, typeLinesOf } from './assistant/type-lines.js';
import { viewSectionOf, viewValuesOf } from './assistant/view-answer.js';
import { assembleText } from './case-summary/assemble.js';
import { viewCoverageOf } from './case-summary/coverage.js';
import { buildSummaryInstructions } from './case-summary/instructions.js';
import { classificationRequestOf, createAskClassifier } from './classify/classifier.js';
import { loadAskFolder } from './folder/load.js';
import { questionsOf } from './offered-questions.js';
import { withTemplateTools } from './assistant/tool-templates.js';
import { hiddenBeside, makeAskFolder, removeAskFolders } from './testing/ask-folder.js';
import { MESSAGE, VIEW_BODY, answerOf, ok, rig } from './testing/assistant-rig.js';

afterAll(removeAskFolders);

const TYPES = { entityTypes: [{ type: 'widget', label: 'Widget', displayName: 'Widget', description: 'MARK-DESCRIPTION' }], relationshipTypes: [] };
const WITH_TYPES = { typeDescriptions: () => TYPES } satisfies Partial<ExtensionRequest>;

async function sourceOf(classification = 'Choose the intent that answers the question. SENTINEL-CLASSIFICATION') {
  const path = makeAskFolder(['demo']);
  writeFileSync(join(path, 'demo', 'classification.md'), classification);
  const loaded = await loadAskFolder({ folder: path, sourceIds: ['demo'] });
  if (!loaded.ok) throw new Error('the folder did not load');
  const source = loaded.folder.source('demo');
  if (source === undefined) throw new Error('the folder has no source');
  return { folder: loaded.folder, source };
}

async function readingOf(request: ExtensionRequest): Promise<SummaryReading> {
  const read = request.readElements;
  if (read === undefined) throw new Error('the request reads no elements');
  return read({ investigationId: 'inv-1', sourceId: 'demo', mask: false, signal: new AbortController().signal }, { entities: [], edges: [], aggregates: [], derived: [] });
}

describe('the builders of the model requests give what the runtime sends', () => {
  it.each([
    ['the classification file', undefined],
    ['the list of questions, when the file names something hidden', ['SENTINEL-CLASSIFICATION']],
  ])('Ask classification, with %s', async (_name, names) => {
    const { folder, source } = await sourceOf();
    const hidden = names === undefined ? undefined : hiddenBeside({ entityTypes: [], relationshipTypes: [], names });
    const sent: unknown[] = [];
    const classifier = createAskClassifier({
      folder: () => folder,
      model: { modelRef: 'm', call: (request) => (sent.push(request), Promise.reject(new Error('stop'))), asProvider: () => ({ complete: () => Promise.reject(new Error('unused')) }) },
    });
    await classifier.classify({ sourceId: 'demo', question: 'MARK-QUESTION', actorId: 'a', actorRole: 'investigator', traceId: 't', patternCatalog: 'MARK-CATALOG', ...(hidden === undefined ? {} : { hidden }) }, new AbortController().signal);
    expect(sent).toEqual([classificationRequestOf(source, hidden, 'MARK-QUESTION', 'MARK-CATALOG')]);
  });

  it('the router and the answer from the view', async () => {
    const r = await rig({ view: ok('{"sentences":[{"text":"Account A-1 is in view.","cites":["n1"]}]}') });
    const request = r.request({ ...VIEW_BODY, selectionKeys: [VIEW_BODY.viewElementKeys[0]] }, WITH_TYPES);
    await answerOf(r.route.handler(request));
    const [routed, viewed] = r.fixture.calls;
    const { source } = await sourceOf();
    const viewText = routed?.values.split('\n\nIn view:\n')[1];
    expect(routed?.instructions).toBe(routerInstructionsOf(r.instructions.prompt, questionsOf(source, undefined).text, false).text);
    expect(routed?.values).toBe(routerValuesOf({ message: MESSAGE, viewElementKeys: [], ...(viewText === undefined ? {} : { viewText }) }));

    const reading = await readingOf(request);
    const assembled = assembleText(reading);
    const typeLines = typeLinesOf(tellableDescriptions(TYPES, undefined), assembled, MESSAGE);
    const selection = [VIEW_BODY.viewElementKeys[0] ?? ''];
    expect(selectedSectionOf(selection, 'demo', assembled)).not.toBe('');
    expect(viewed?.values).toBe(viewValuesOf({ message: MESSAGE, sourceId: 'demo', selection, assembled, typeLines, section: viewSectionOf([], undefined) }));
  });

  it('the tool loop: its first request and the one after a read', async () => {
    const model = fakeModel()
      .respondWithTools([{ name: 'view', args: {}, id: 'call-1' }])
      .respondWithTools([{ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is in view.', cites: ['n1'] }] }] }, id: 'call-2' }])
      .respond(new AIMessage('Done.'));
    const bound: { name: string; description: string; schema: unknown }[][] = [];
    const bind = model.bindTools.bind(model);
    model.bindTools = (tools) => (bound.push(tools as (typeof bound)[number]), bind(tools));
    const r = await rig({ agent: { model, maxInputTokens: 200_000 } });
    const request = r.request(VIEW_BODY, WITH_TYPES);
    await answerOf(r.route.handler(request));
    const [first, second] = model.calls;

    const { folder } = await sourceOf();
    const source = withTemplateTools(folder)?.source('demo');
    const system = agentSystemOf(buildSummaryInstructions('You answer from what was read. SENTINEL-AGENT-PROMPT', '').text, source === undefined ? undefined : questionsOf(source, undefined).text);
    expect(first?.messages.map((message) => message.content)).toEqual([[{ type: 'text', text: system }], agentUserOf(MESSAGE, undefined)]);

    const shape = ({ name, description, schema }: { name: string; description: string; schema: unknown }) => ({ name, description, schema: schema instanceof z.ZodType ? z.toJSONSchema(schema) : schema });
    const offered = new Map(bound[0]?.map((tool) => [tool.name, shape(tool)]));
    expect(offered.get('answer')).toEqual(shape(answerToolSpecOf(false)));
    expect(offered.get('byId')).toEqual(shape(productToolSpecOf({ name: 'byId', kind: 'intent', parameters: ['id'], available: true })));

    const reading = await readingOf(request);
    const names = typeNamesOf(request, 'demo');
    const { assembled } = assembleResults([], assembleText(reading), names, viewCoverageOf(reading, names));
    const meaning = typeLinesOf(TYPES, assembled, MESSAGE).section;
    expect(meaning).not.toBe('');
    expect(second?.messages.at(-1)?.content).toBe(readResultOf(assembled, [], meaning));
  });
});
