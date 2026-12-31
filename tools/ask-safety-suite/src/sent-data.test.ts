import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../../../services/api/src/testing/ask-folder.js';
import { plainNode } from '../../../services/api/src/testing/entity-fixtures.js';
import { startAssistantRig, type AssistantRig, type AssistantRigOptions } from './assistant-rig.js';
import { startModelStub, type ModelStub } from './stub.js';

/** What the administration page says is sent to the model, each statement held to the requests the stand-in received from the real application. */
let stub: ModelStub;
beforeAll(async () => {
  stub = await startModelStub();
});
afterAll(async () => {
  removeAskFolders();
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

const start = (over: Partial<AssistantRigOptions> = {}): Promise<AssistantRig> =>
  startAssistantRig({ stub, respond: (call) => (['entity-load', 'entity-load-many', 'file-query'].includes(call.templateId) ? { status: 'rows', rows: [{ n: widgetNode }] } : undefined), ...over });

let keys = 0;
async function summarize(rig: AssistantRig, replies: readonly string[], mask = false, ref: typeof WIDGET = WIDGET) {
  const before = stub.requests.length;
  stub.replies.push(...replies);
  const response = await rig.app.inject({ method: 'POST', url: '/v1/summary', payload: { sourceId: 'demo', investigationId: rig.investigationId, mask, entities: [ref] }, headers: { 'idempotency-key': `sent-data-key-${String((keys += 1)).padStart(16, '0')}` } });
  expect(response.statusCode, response.body).toBe(200);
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
    await rig.close();
  });
});
