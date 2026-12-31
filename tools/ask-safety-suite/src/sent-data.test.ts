import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ASK_SAVED_PATTERN_NOTE, SETTING_KEYS, settingKeySchema } from '@neburyx/contracts';
import { createEnterpriseExtension } from '@neburyx/ee-ask';
import { removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import { plainNode } from '../../../services/api/src/testing/entity-fixtures.js';
import { startAssistantRig, type AssistantRig, type AssistantRigOptions } from './assistant-rig.js';
import { folderOf, reply } from './fixtures.js';
import { recordingRunStore, startPatternRig, startRig } from './rig.js';
import { startModelStub, type ModelStub } from './stub.js';

/** What the administration page says is sent to the model, each statement held to the requests the stand-in received from the real application. */
const folder = mkdtempSync(join(tmpdir(), 'sent-data-'));
let stub: ModelStub;
beforeAll(async () => {
  stub = await startModelStub();
});
afterAll(async () => {
  removeAskFolders();
  rmSync(folder, { recursive: true, force: true });
  await stub.close();
});

/** The name the scripted source gives a widget; the property is sensitive in its mapping. */
const NAME = 'Ana Silva';
const widgetNode = plainNode(['Widget'], { widgetId: 'W-1', ownerName: NAME }, '4:s:W-1');
const WIDGET = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
const KEY = JSON.stringify(['node', 'demo', 'widget', 'W-1']);
const route = (value: Record<string, unknown>): string => JSON.stringify(value);
const sentences = (text: string): string => JSON.stringify({ sentences: [{ text, cites: ['n1'] }] });
const DRAFT = sentences('Widget W-1 is in view.');

const typologyFile = (): string => {
  const path = join(folder, 'typology.md');
  writeFileSync(path, '# Shapes\n\n- MARKTYPOLOGY ring: links return to an element.\n');
  return path;
};

const start = (over: Partial<AssistantRigOptions> = {}): Promise<AssistantRig> =>
  startAssistantRig({ stub, respond: (call) => (['entity-load', 'entity-load-many', 'file-query'].includes(call.templateId) ? { status: 'rows', rows: [{ n: widgetNode }] } : undefined), ...over });

let keys = 0;
async function summarize(rig: AssistantRig, replies: readonly string[], mask = false, ref: typeof WIDGET = WIDGET) {
  const before = stub.requests.length;
  stub.replies.push(...replies);
  const response = await rig.app.inject({ method: 'POST', url: '/v1/summary', payload: { sourceId: 'demo', investigationId: rig.investigationId, mask, entities: [ref] }, headers: { 'idempotency-key': `sent-data-key-${String((keys += 1)).padStart(16, '0')}` } });
  expect(response.statusCode, response.body).toBe(200);
  token = response.json<{ summaryToken?: string }>().summaryToken;
  return stub.requests.slice(before);
}
let token: string | undefined;

const EDGE_KEY = JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-1']);
/** The line of the elements in view that a routing request holds for the widget. */
const widgetLine = (body: string): string =>
  (JSON.parse(body) as { messages: { content: string | { text?: string }[] }[] }).messages
    .flatMap(({ content }) => (typeof content === 'string' ? [content] : content.map((block) => block.text ?? '')))
    .join('\n')
    .split('\n')
    .find((line) => / \| "widget" \| "W-1"/u.test(line)) ?? '';
/** The text of each result of a read a request of a tool step holds. */
const toolResults = (body: string): string[] => (JSON.parse(body) as { messages: { content: unknown }[] }).messages.flatMap(({ content }) => (Array.isArray(content) ? (content as { type: string; content?: unknown }[]).filter((block) => block.type === 'tool_result').map((block) => JSON.stringify(block.content)) : []));
const isStep = (body: string): boolean => 'tools' in (JSON.parse(body) as Record<string, unknown>);
const stepsReplies = (tool: string, ...more: string[]): string[] => [route({ route: 'view' }), JSON.stringify({ tool, values: {} }), ...more, '{"done":true}', sentences('Widget W-1 is in view.')];

/** What one turn of the assistant sent: the request of each of its model calls, in order. */
async function turnSent(rig: AssistantRig, message: string, replies: readonly string[], over: Record<string, unknown> = {}): Promise<string[]> {
  const before = stub.requests.length;
  const answer = await rig.turn(message, replies, { viewElementKeys: [KEY], ...over });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return stub.requests.slice(before);
}

const modelCalls = (rig: AssistantRig) => rig.events().flatMap((event) => (event.detail !== undefined && 'ai' in event.detail && event.detail.ai !== undefined ? [{ action: event.action, ai: event.detail.ai, detail: event.detail }] : []));

describe('what the case summary sends', () => {
  it('is the elements of the view with their type, title, ID and properties, and a sensitive value masked only when the person is not shown it', async () => {
    const rig = await start({ summary: true, stores: true });
    const [open] = await summarize(rig, [DRAFT]);
    for (const part of ['\\"widget\\"', 'title:', 'id: \\"W-1\\"', 'ownerName', NAME]) expect(open).toContain(part);
    const [masked] = await summarize(rig, [DRAFT], true);
    expect(masked).toContain('ownerName');
    expect(masked).not.toContain(NAME);
    await rig.close();
  });

  it('is sent masked under the role policy, for a request that does not ask for masking', async () => {
    const rig = await start({ summary: true, stores: true, role: 'administrator' });
    const [sent] = await summarize(rig, [DRAFT]);
    expect(sent).toContain('(masked)');
    expect(sent).not.toContain(NAME);
    await rig.close();
  });

  it('is asked for again with the same content and a fixed note when the reply cannot be used', async () => {
    const rig = await start({ summary: true, stores: true });
    const [first, second] = await summarize(rig, ['not a summary', DRAFT]);
    const note = 'Your last reply did not fit the reply format. Reply again, in the reply format only.';
    expect(second).toContain(note);
    expect(second?.replace(`\\n\\n${note}`, '')).toBe(first);
    await rig.close();
  });

  it('is recorded with the model, the instructions’ name, version and hash, the token counts and the run, and no text sent or received', async () => {
    const rig = await start({ summary: true, stores: true });
    await summarize(rig, [sentences('Widget W-1 is in view MARKREPLY.')]);
    // beside the audit log, the application's own record keeps what was sent and what came back
    for (const part of [NAME, 'MARKREPLY']) expect(rig.summaryCallText(), part).toContain(part);
    const [call] = modelCalls(rig).filter(({ ai }) => ai.promptId === 'case-summary');
    expect(Object.keys(call?.ai ?? {}).sort()).toEqual(['cacheReadTokens', 'cacheWriteTokens', 'modelRef', 'promptId', 'promptSha256', 'promptVersion', 'runId', 'tokensIn', 'tokensOut']);
    expect(JSON.stringify(rig.events())).not.toMatch(/Ana Silva|MARKREPLY/u);
    await rig.close();
  });
});

describe('what the assistant sends', () => {
  const FIRST = 'MARKFIRST what is in view?';
  const SECOND = 'MARKSECOND and what else?';
  const REPLY = 'Widget W-1 is the element in view.';
  const repliesOf = (text: string): string[] => [route({ route: 'view' }), JSON.stringify({ tool: 'view', values: {} }), '{"done":true}', sentences(text)];
  const replies = repliesOf(REPLY);

  async function twoTurns(settings: Record<string, string>) {
    const rig = await start({ threads: true, settings });
    const first = await rig.turn(FIRST, replies, { viewElementKeys: [KEY] });
    expect(first.body, JSON.stringify(first.body)).toMatchObject({ status: 'answered' });
    await rig.threadWritten(1);
    const before = stub.requests.length;
    expect((await rig.turn(SECOND, repliesOf('Nothing is in view.'), { viewElementKeys: [] })).status).toBe(200);
    const sent = stub.requests.slice(before);
    await rig.close();
    const tools = (body: string): boolean => 'tools' in (JSON.parse(body) as Record<string, unknown>);
    return { router: sent[0] ?? '', steps: sent.filter(tools) };
  }

  it('gives the tool steps the earlier questions and answers while that is on, and not while it is off; the titles of earlier elements go to the first request either way', async () => {
    const on = await twoTurns({});
    const off = await twoTurns({ NEBURYX_ASSISTANT_CONTEXT_TEXT: 'false' });
    for (const turn of [on, off]) {
      expect(turn.router).toContain('MARKSECOND');
      expect(turn.router).toContain('Earlier turns of this thread');
      expect(turn.router).toContain(NAME);
      expect(turn.steps.length).toBeGreaterThan(0);
    }
    expect(on.steps.join('\n')).toContain('MARKFIRST');
    expect(on.steps.join('\n')).toContain(REPLY);
    expect(off.steps.join('\n')).not.toContain('MARKFIRST');
    expect(off.steps.join('\n')).not.toContain(REPLY);
  });

  it('is recorded per call with the model, the instructions’ name, version and hash, the token counts and the run, and no text sent or received', async () => {
    const rig = await start({ threads: true });
    await rig.turn(FIRST, replies, { viewElementKeys: [KEY] });
    await rig.threadWritten(1);
    // beside the audit log, the application's own records keep what was sent and what came back, and the thread keeps the question and the answer
    expect(rig.callText()).toContain('MARKFIRST');
    expect(rig.callText()).toContain(REPLY);
    expect(rig.threadText()).toContain('MARKFIRST');
    expect(rig.threadText()).toContain(REPLY);
    await rig.clearChat();
    expect(rig.callText()).not.toContain('MARKFIRST');
    expect(rig.threadText()).not.toContain('MARKFIRST');
    const calls = modelCalls(rig);
    expect(calls.length).toBeGreaterThan(1);
    for (const { ai } of calls) expect(Object.keys(ai).sort()).toEqual(['cacheReadTokens', 'cacheWriteTokens', 'modelRef', 'promptId', 'promptSha256', 'promptVersion', 'runId', 'tokensIn', 'tokensOut']);
    expect(JSON.stringify(rig.events())).not.toMatch(/MARKFIRST|Ana Silva|is the element in view/u);
    await rig.close();
  });
});

describe('an identifier the mapping marks personal', () => {
  it('is named by a token in place of the ID, and its value in the title and properties follows masking', async () => {
    const holder = plainNode(['Holder'], { holderRef: 'MARKIDENTIFIER-77' }, '4:s:H-1');
    const rig = await start({
      summary: true,
      stores: true,
      moreEntities: [{ type: 'holder', label: 'Holder', stable_id: 'holderRef', pii: [{ property: 'holderRef', class: 'text' }] }],
      moreIntents: { holders: { parameters: ['id'], query: 'MATCH (n:Holder) WHERE n.holderRef = $id RETURN n LIMIT 5' } },
      respond: (call) => (['entity-load', 'entity-load-many', 'file-query'].includes(call.templateId) ? { status: 'rows', rows: [{ n: holder }] } : undefined),
    });
    // the token is read off an answer: the mapping alone does not give it
    const answer = await rig.turn('Show the holder typed-value', [route({ route: 'ask', intent: 'holders', entities: { id: 'typed-value' } }), '{"done":true}', JSON.stringify({ sentences: [{ text: 'One holder is in view.', cites: ['r1'] }] })]);
    const token = /"stableId":"(p1\.[^"]+)"/u.exec(JSON.stringify(answer.body))?.[1] ?? '';
    expect(token).not.toBe('');
    const ref = { sourceId: 'demo', entityType: 'holder', stableId: token };

    const [open] = await summarize(rig, [DRAFT], false, ref);
    expect(open).toContain(`id: \\"${token}\\"`);
    expect(open).not.toContain('id: \\"MARKIDENTIFIER');
    expect(open).toContain('holderRef: \\"MARKIDENTIFIER-77\\"');

    const [masked] = await summarize(rig, [DRAFT], true, ref);
    expect(masked).toContain(token);
    expect(masked).not.toContain('MARKIDENTIFIER');

    const key = JSON.stringify(['node', 'demo', 'holder', token]);
    const before = stub.requests.length;
    const turn = await rig.turn('What is in view?', stepsReplies('view'), { viewElementKeys: [key], mask: true });
    expect(turn.status, JSON.stringify(turn.body)).toBe(200);
    const asked = stub.requests.slice(before);
    expect(asked[0]).toContain(token);
    expect(asked.filter(isStep).at(-1)).toContain(token);
    expect(asked.join('\n')).not.toContain('MARKIDENTIFIER');
    await rig.close();
  });
});

describe('what the assistant sends with a message', () => {
  const PROSE = 'MARKTYPED is Ana Silva linked? Call +1 415 555 0100.';

  it('is the message as typed, the keys, types, IDs and relationships in view, which are selected and which the investigation was opened on, the earlier titles, the person’s saved patterns with the counts and time gaps of their steps and without their condition values, and the operator’s classification instructions', async () => {
    const rig = await start({ threads: true, classification: 'MARKCLASS choose.', moreEntities: [{ type: 'crate', label: 'Crate', stable_id: 'crateId', filterable: ['colour'] }], moreRelationships: [{ type: 'PACKED_IN', from: 'widget', to: 'crate', observed_at: 'packedAt' }] });
    const saved = await rig.app.inject({ method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', name: 'MARKPATTERN makers', kind: 'definition', definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['PACKED_IN'], direction: 'out', arrivesAt: 'crate', conditions: [{ op: 'eq', on: 'neighbor', property: 'colour', value: { kind: 'text', value: 'MARKCONDITION' } }], fan: { atLeast: 9 } }, { relationshipTypes: ['PACKED_IN'], direction: 'in', arrivesAt: 'widget', conditions: [], after: 'previous', within: { hours: 7 } }] } } });
    expect(saved.statusCode, saved.body).toBeLessThan(300);
    const over = { viewElementKeys: [KEY, EDGE_KEY], selectionKeys: [KEY] };
    await turnSent(rig, 'What is in view?', stepsReplies('view'), over);
    await rig.threadWritten(1);
    const [router = ''] = await turnSent(rig, PROSE, stepsReplies('view'), over);
    for (const part of [PROSE, 'n1', 'widget', 'W-1', 'MADE_FROM', 'Earlier turns of this thread', NAME, 'MARKPATTERN makers', 'no later than 7 hours after it', 'at least 9 neighbours', 'MARKCLASS choose.']) expect(router, part).toContain(part);
    expect(widgetLine(router)).toMatch(/ \(selected\) \(anchor\)$/u);
    const [unselected = ''] = await turnSent(rig, PROSE, stepsReplies('view'), { viewElementKeys: over.viewElementKeys });
    expect(widgetLine(unselected)).toMatch(/ \(anchor\)$/u);
    expect(widgetLine(unselected)).not.toContain('(selected)');
    expect(router).not.toContain('MARKCONDITION');
    await rig.close();
  });

  it('is, for an answer from the view, also the titles and properties, the selection, the type descriptions, the typology and the sentences of an attached summary', async () => {
    const rig = await start({ summary: true, stores: true, maxSteps: 1, descriptions: { widget: 'MARKDESCRIPTION of a widget.' }, settings: { NEBURYX_ASSISTANT_TYPOLOGY_FILE: typologyFile() } });
    await summarize(rig, [sentences('Widget W-1 is plainly listed.')]);
    const sent = await turnSent(rig, 'What is in view?', [route({ route: 'view' }), sentences('Widget W-1 is in view.')], { selectionKeys: [KEY], summaryToken: token });
    const view = sent[1] ?? '';
    for (const part of ['title:', NAME, 'ownerName', 'has selected these elements in view, by key: n1', 'MARKDESCRIPTION', 'MARKTYPOLOGY', 'plainly listed']) expect(view, part).toContain(part);
    await rig.close();
  });

  it('is, for an answer with an attached summary, also the elements only the summary cites', async () => {
    const rig = await start({ summary: true, stores: true, maxSteps: 1 });
    await summarize(rig, [sentences('Widget W-2 is plainly listed.')], false, { ...WIDGET, stableId: 'W-2' });
    const sent = await turnSent(rig, 'What is in view?', [route({ route: 'view' }), sentences('Widget W-1 is in view.')], { summaryToken: token });
    expect(sent[0]).not.toContain('W-2');
    expect(sent[1]).toContain('W-2');
    await rig.close();
  });

  it('is, in a tool step after an answer that is not accepted, the conversation again with the model’s own reply and what was removed', async () => {
    const rig = await start();
    const answer = JSON.stringify({ sentences: [{ text: 'Widget W-1 is in view.', cites: ['n1'] }, { text: 'MARKREMOVED is linked.', cites: ['n9'] }] });
    const steps = (await turnSent(rig, 'What is in view?', [route({ route: 'view' }), JSON.stringify({ tool: 'view', values: {} }), '{"done":true}', answer])).filter(isStep);
    const last = steps.at(-1) ?? '';
    expect(toolResults(last).join('\n')).toContain('ownerName');
    for (const part of ['MARKREMOVED is linked.', 'removed']) expect(toolResults(last).at(-1), part).toContain(part);
    expect(last).toContain('"type":"tool_use"');
    await rig.close();
  });

  it('is, for the overview, a request the product writes in place of the message', async () => {
    const rig = await start({ maxSteps: 1 });
    const sent = await turnSent(rig, 'MARKVERDICT is this owner laundering money?', [route({ route: 'refuse', cause: 'verdict' }), JSON.stringify({ sentences: [{ text: 'A widget is made from a gadget.', cites: ['e1'] }] })], { viewElementKeys: [KEY, EDGE_KEY] });
    expect(sent).toHaveLength(2);
    for (const part of ['Describe only what the elements in view are connected by', 'title:', NAME, 'W-1', 'ownerName', 'MADE_FROM']) expect(sent[1], part).toContain(part);
    expect(sent[1]).not.toContain('MARKVERDICT');
    await rig.close();
  });

  it('is, in the tool steps, also the reads’ names and descriptions and what they return: elements, the typology, a drafted summary and stored AI notes', async () => {
    const rig = await start({ summary: true, stores: true, descriptions: { widget: 'MARKDESCRIPTION of a widget.' }, settings: { NEBURYX_ASSISTANT_TYPOLOGY_FILE: typologyFile() } });
    const tools = (body: string): { name: string; description: string }[] => (JSON.parse(body) as { tools: { name: string; description: string }[] }).tools;
    const read = (await turnSent(rig, 'What shapes?', stepsReplies('view', JSON.stringify({ tool: 'typology', values: {} })))).filter(isStep);
    expect(tools(read[0] ?? '{}').map((tool) => tool.name)).toEqual(expect.arrayContaining(['view', 'typology', 'ai-notes', 'ai-summary']));
    for (const tool of tools(read[0] ?? '{}')) expect(tool.description, tool.name).not.toBe('');
    for (const part of [NAME, 'ownerName', 'MARKDESCRIPTION']) expect(read.at(-1), part).toContain(part);
    expect(read[0]).toContain('MARKTYPOLOGY');
    expect(toolResults(read.at(-1) ?? '{}').at(-1)).toContain('MARKTYPOLOGY');

    const drafted = (await turnSent(rig, 'Draft a summary.', stepsReplies('ai-summary', sentences('Widget W-1 is drafted here.')))).filter(isStep);
    expect(drafted.at(-1)).toContain('drafted here');

    await summarize(rig, [sentences('Widget W-1 is noted here.')]);
    const copied = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${rig.investigationId}/draft/ai-notes`, payload: { summaryToken: token, version: 1 } });
    expect(copied.statusCode, copied.body).toBeLessThan(300);
    const noted = (await turnSent(rig, 'What do my notes say?', stepsReplies('ai-notes'))).filter(isStep);
    expect(noted[0]).not.toContain('noted here');
    expect(noted.at(-1)).toContain('noted here');
    await rig.close();
  });

  it.each([
    ['the request that routes it', 'not a route', route({ route: 'view' }), 0, 'Your last reply was not a route. Reply with one route object only: start with { and write nothing before or after it, no reasoning.'],
    ['an answer made with an attached summary', 'not an answer', sentences('Widget W-1 is in view.'), 1, 'Your last reply did not fit the reply format. Reply again, in the reply format only.'],
  ])('is asked again, for %s, with the same content and a fixed note', async (_name, unusable, usable, at, note) => {
    const rig = await start({ summary: true, stores: true });
    await summarize(rig, [sentences('Widget W-1 is plainly listed.')]);
    const replies = at === 0 ? [unusable, usable, sentences('Widget W-1 is in view.')] : [route({ route: 'view' }), unusable, usable];
    const sent = await turnSent(rig, 'What is in view?', replies, { summaryToken: token });
    expect(sent[at + 1]).toContain(note);
    expect((sent[at + 1] ?? '').replace(`\\n\\n${note}`, '')).toBe(sent[at]);
    await rig.close();
  });

  it('is sent with property values and titles masked when the person is not shown them, earlier ones included, while what they type is sent as typed', async () => {
    const rig = await start({ threads: true });
    const [router, ...rest] = await turnSent(rig, 'What is in view?', stepsReplies('view'));
    expect([router, ...rest].join('\n')).toContain(NAME);
    await rig.threadWritten(1);
    const masked = await turnSent(rig, 'And now?', stepsReplies('view'), { mask: true });
    expect(masked.join('\n')).toContain('(masked)');
    expect(masked.join('\n')).not.toContain(NAME);
    const typed = await turnSent(rig, 'Is Ana Silva in view?', stepsReplies('view'), { mask: true });
    expect(typed[0]).toContain('Is Ana Silva in view?');
    expect(typed.join('\n').replaceAll('Is Ana Silva in view?', '')).not.toContain(NAME);
    await rig.close();
  });

  it('holds no more earlier turns than the number set', async () => {
    const rig = await start({ threads: true, settings: { NEBURYX_ASSISTANT_CONTEXT_TURNS: '1' } });
    await turnSent(rig, 'MARKONE?', stepsReplies('view'));
    await rig.threadWritten(1);
    await turnSent(rig, 'MARKTWO?', stepsReplies('view'));
    await rig.threadWritten(2);
    const sent = (await turnSent(rig, 'MARKTHREE?', stepsReplies('view'))).join('\n');
    expect(sent).toContain('MARKTWO');
    expect(sent).not.toContain('MARKONE');
    await rig.close();
  });

  it('takes the two context settings from the deployment alone: the console has no such setting', () => {
    expect(SETTING_KEYS.filter((key) => /context/iu.test(key))).toEqual([]);
    for (const name of ['NEBURYX_ASSISTANT_CONTEXT_TEXT', 'NEBURYX_ASSISTANT_CONTEXT_TURNS']) expect(settingKeySchema.safeParse(name).success).toBe(false);
  });
});

describe('what Ask sends and records', () => {
  const extensionRig = () => {
    const store = recordingRunStore();
    return { store, extension: createEnterpriseExtension({ modelBaseUrl: stub.baseUrl, runStore: store.factory }) };
  };

  it('is the question and the saved patterns’ names and structure without condition values, and its record holds no text sent or received', async () => {
    const { store, extension } = extensionRig();
    const rig = await startPatternRig({ extension, stub, rows: store.rows, folder: folderOf() });
    await rig.save('MARKPATTERN ring', { definition: { anchorType: 'maker', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker', conditions: [{ op: 'eq', on: 'neighbor', property: 'tier', value: { kind: 'text', value: 'MARKCONDITION' } }] }] } });
    await rig.ask('MARKQUESTION who?', reply(null));
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0]).toContain(JSON.stringify(ASK_SAVED_PATTERN_NOTE).slice(1, -1));
    expect(stub.requests[0]).toContain('MARKPATTERN ring');
    expect(stub.requests[0]).toContain('1 condition (neighbor ');
    expect(stub.requests[0]).not.toContain('MARKCONDITION');
    const [call] = rig.modelEvents.flatMap((event) => (event.detail !== undefined && 'ai' in event.detail && event.detail.ai !== undefined ? [{ ai: event.detail.ai, event }] : []));
    expect(Object.keys(call?.ai ?? {}).sort()).toEqual(['cacheReadTokens', 'cacheWriteTokens', 'modelRef', 'promptId', 'promptSha256', 'promptVersion', 'tokensIn', 'tokensOut']);
    expect(call?.event.result).toBe('success');
    expect(JSON.stringify([rig.appEvents, rig.modelEvents])).not.toMatch(/MARKQUESTION|MARKPATTERN|"intent":null/u);
    await rig.close();
  });

  it('sends nothing, and neither do the other features, while the deployment has them off', async () => {
    const store = recordingRunStore();
    const off = createEnterpriseExtension({ modelBaseUrl: stub.baseUrl, runStore: store.factory, features: { ask: false, summary: false, assistant: false } });
    const rig = await startRig({ extension: off, stub, rows: store.rows, folder: folderOf() });
    expect(Object.values(off.aiAvailability?.() ?? {}).map((feature) => feature.available)).toEqual([false, false, false, false]);
    for (const [url, payload] of [['/v1/ask', { sourceId: 'demo', question: 'Who?' }], ['/v1/summary', { sourceId: 'demo', investigationId: '0192f000-0000-7000-8000-000000000042', entities: [WIDGET], mask: false }], ['/v1/assistant/turn', { sourceId: 'demo', investigationId: '0192f000-0000-7000-8000-000000000042', message: 'Who?', viewElementKeys: [] }]] as const) {
      expect((await rig.post(url, payload)).status, url).toBeGreaterThanOrEqual(400);
    }
    expect(stub.requests).toEqual([]);
    await rig.close();
  });
});
