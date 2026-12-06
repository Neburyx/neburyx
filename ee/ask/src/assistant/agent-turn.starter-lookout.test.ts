import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { ExtensionRefusal, parseAuditDetail, type AuditEvent, type GraphNode } from '@neburyx/contracts';
import { STEP_ACTION } from '@neburyx/ee-assistant-agent';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, nodeOf, ok, rig, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { heavyResult, okResult } from '../testing/assistant-rig.js';
import { allowedToolNames } from '../testing/tool-allowlist.js';
import { productStarterOffer } from './starter-production.js';
import { readAssistantSettings } from './settings.js';
import { starterFinding, starterReadOf, starterRemainder, type StarterRead } from './starter-read.js';
import { listOf } from '../summary/core.js';

afterAll(removeAskFolders);

const VIEW = ok('{"route":"view"}');
const view = { name: 'view', args: {} };
const elements = (keys: unknown) => ({ name: 'get_elements', args: { keys } });
const answerOn = (text: string, cites: string[]) => ({ name: 'answer', args: { blocks: [{ kind: 'sentences', sentences: [{ text, cites }] }] } });
const stepsOf = (events: readonly AuditEvent[]) => events.filter((event) => event.action === STEP_ACTION).map((event) => parseAuditDetail(event.detail).step);

const withProperties = (id: string, properties: GraphNode['properties']): GraphNode => ({ ...nodeOf(id), properties });

interface Script {
  readonly calls: readonly (readonly { name: string; args: Record<string, unknown> }[])[];
  readonly answer?: ReturnType<typeof answerOn>;
  readonly over?: RigOptions;
  readonly env?: Record<string, string>;
  readonly rowsAllowed?: number;
  /** The nodes the second read of elements returns (the first is the view's). */
  /** Filled with the rig's cancel once the rig is built, for a read that has to be stopped from inside. */
  readonly bind?: { expire?: () => void };
  readonly second?: (refs: unknown) => readonly GraphNode[];
}

async function turnOf(script: Script) {
  let model = fakeModel();
  for (const call of script.calls) model = model.respondWithTools([...call]);
  const final = model.respondWithTools([script.answer ?? answerOn(`${V.title} A-1 is in view.`, ['n1'])]).respond(new AIMessage('Done.'));
  const read = readAssistantSettings(script.env ?? {});
  if (!read.ok) throw new Error('the default settings are not valid');
  const { settings } = read;
  let reads = 0;
  const r = await rig({
    reply: VIEW,
    agent: { model: final, maxCalls: 8, starter: productStarterOffer({ settings: () => settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => script.rowsAllowed }) },
    ...(script.second === undefined ? {} : { readNodes: (refs) => {
      reads += 1;
      return reads === 1 ? [nodeOf('A-1'), nodeOf('A-2')] : script.second?.(refs) ?? [];
    } }),
    ...script.over,
  });
  if (script.bind !== undefined) script.bind.expire = r.expire;
  const outcome = await answerOf(r.route.handler(r.request(VIEW_BODY))).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  return { r, outcome, model: final };
}

const toolTexts = (model: unknown, name: string): string[] => {
  const calls = (model as { calls?: { messages: { type?: string; name?: string; content: unknown }[] }[] }).calls ?? [];
  const last = calls.at(-1)?.messages ?? [];
  return last.filter((message) => message.type === 'tool' && message.name === name).map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)));
};

describe('what a read by key brings that the view line did not have', () => {
  it('keeps the element\'s key and title and writes the values the read returned, so a fact only the read holds can be cited', async () => {
    const second = () => [withProperties('A-1', [{ key: 'code', dataClass: 'text', masked: false, value: 'ZX-77' }])];
    const { model, outcome } = await turnOf({ calls: [[view], [elements(['n1'])]], second, answer: answerOn(`${V.title} A-1 has the code ZX-77.`, ['n1']) });
    expect(toolTexts(model, 'get_elements').join('\n')).toMatch(/n1: .*code: "ZX-77"/u);
    expect(JSON.stringify(outcome)).toContain('has the code ZX-77');
    // the view alone does not hold the value: the same answer without the read is not kept
    const without = await turnOf({ calls: [[view]], answer: answerOn(`${V.title} A-1 has the code ZX-77.`, ['n1']) });
    expect(JSON.stringify(without.outcome)).not.toContain('has the code ZX-77');
  });

  it('writes a masked value as masked and never cites it, a cut text with its limit, and a value left out for its size as left out', async () => {
    const second = () => [withProperties('A-1', [
      { key: 'phone', dataClass: 'unknown', masked: true, maskedBy: 'request' },
      { key: 'note', dataClass: 'text', masked: false, value: 'begin', truncated: { limit: 5 } },
      { key: 'blob', dataClass: 'text', masked: false, truncated: { limit: 5 } },
    ])];
    const { model, outcome } = await turnOf({ calls: [[view], [elements(['n1'])]], second, answer: answerOn(`${V.title} A-1 has the phone 555-0100.`, ['n1']) });
    const text = toolTexts(model, 'get_elements').join('\n');
    expect(text).toContain('phone: (masked)');
    expect(text).toMatch(/note: "begin".*5/u);
    expect(text).toMatch(/blob: .*left out.*5|blob: .*5.*left out/iu);
    expect(JSON.stringify(outcome)).not.toContain('555-0100');
  });
});

describe('what the model reads of a read that gave no element', () => {
  it('is a sentence for a refusal, never the result\'s own text, with no further read and one event', async () => {
    let reads = 0;
    const { r, model } = await turnOf({ calls: [[view], [elements(['n1'])]], over: { readNodes: () => {
      reads += 1;
      if (reads > 1) throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
      return [nodeOf('A-1'), nodeOf('A-2')];
    } } });
    const text = toolTexts(model, 'get_elements').join('\n');
    expect(text).toMatch(/^Not read: the read was refused/u);
    expect(text).not.toContain('"status"');
    expect(r.elementReads).toHaveLength(2);
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['ok', 'denied']);
  });

  it('fails the turn closed when the gate could not write its own audit record', async () => {
    let reads = 0;
    const { outcome } = await turnOf({ calls: [[view], [elements(['n1'])]], over: { readNodes: () => {
      reads += 1;
      if (reads > 1) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
      return [nodeOf('A-1'), nodeOf('A-2')];
    } } });
    expect(JSON.stringify(outcome)).toMatch(/AUDIT_UNAVAILABLE|unavailable/iu);
  });
});

describe('the rows and references a call may use', () => {
  it('refuses before any read a call that names more elements than the rows left, with the rows ceiling', async () => {
    const { r } = await turnOf({ calls: [[view], [elements(['n1', 'n2'])]], rowsAllowed: 1 });
    expect(stepsOf(r.events).map((step) => [step?.outcome, step?.ceiling])).toEqual([['ok', undefined], ['over-ceiling', 'rows']]);
    expect(r.elementReads).toHaveLength(1);
  });

  it('refuses a call that names more keys than the references the settings allow, below the tool maximum', async () => {
    const { r } = await turnOf({ calls: [[view], [elements(['n1', 'n2', 'n1'])]], env: { NEBURYX_ASSISTANT_MAX_REFERENCES: '2' } });
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['ok', 'invalid-arguments']);
    expect(r.elementReads).toHaveLength(1);
  });
});

describe('the lines of a read, as typed evidence', () => {
  const read = (over: Partial<StarterRead> = {}): StarterRead => ({ kind: 'elements', listed: listOf([]), notRead: [], partial: false, unlisted: 0, ...over });
  it('label the shown figure exact and bind it to typed evidence when nothing was left out', () => {
    expect(starterFinding(read())).toBe('0 shown · exact');
    expect(starterRemainder(read(), 's1').remainder?.coverage).toMatchObject({ retrieved: { quality: 'exact', value: 0 }, notRetrieved: { quality: 'exact', value: 0 } });
  });
  it.each([
    ['exact', 3, '3 not yet retrieved · exact'],
    ['estimated', 3, '~ 3 not yet retrieved · estimated'],
    ['lowerBound', 3, '≥ 3 not yet retrieved · lower bound'],
  ] as const)('label what was not read with its quality: %s', (quality, value, phrase) => {
    const partial = read({ partial: true, notRead: [{ code: 'not-available', count: { quality, value, scope: 'input' } }] });
    expect(starterFinding(partial)).toContain(phrase);
    const stated = starterRemainder(partial, 's1');
    expect(stated.remainder?.coverage).toMatchObject({ notRetrieved: { quality, value } });
    if (quality !== 'exact') expect(stated.count).toMatchObject({ key: 's1', label: { quality, value } });
  });
  it('state an unknown count as unknown, and never add counts of two units', () => {
    const unknown = read({ partial: true, notRead: [{ code: 'x', count: { quality: 'unknown' } }] });
    expect(starterFinding(unknown)).toContain('count unknown');
    expect(starterRemainder(unknown, 's1').count).toMatchObject({ label: { quality: 'unknown' } });
    const mixed = read({ partial: true, notRead: [{ code: 'a', count: { quality: 'exact', value: 2, scope: 'input' } }, { code: 'b', count: { quality: 'exact', value: 3, scope: 'members' } }] });
    expect(starterFinding(mixed)).not.toContain('5');
    expect(starterFinding(mixed)).toContain('count unknown');
  });
  it('are no read at all for a result whose node or relationship has not the library\'s shape', () => {
    const bad = JSON.stringify({ status: 'ok', output: { nodes: [{ ref: { sourceId: 's', entityType: 'T', stableId: 'a' }, values: 'x' }], edges: [] }, citations: [], coverage: { scope: 'input', retrieved: { quality: 'exact', value: 1, scope: 'input' }, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' } } });
    expect(starterReadOf(bad)).toBeUndefined();
  });
});

describe('a key of a read the model has not yet seen', () => {
  it('is not citable in the reply that made the read', async () => {
    const { outcome } = await turnOf({ calls: [[view], [elements(['n1']), answerOn('The read of elements by key found one element.', ['s1'])]] });
    expect(JSON.stringify(outcome)).not.toContain('found one element');
    expect(JSON.stringify(outcome)).toContain('is in view.');
  });
});

describe('a read the request\'s cancel stops while it is in the gate', () => {
  it('is recorded as one failed step with no cost, and no result reaches the answer', async () => {
    const bind: { expire?: () => void } = {};
    const { r, outcome } = await turnOf({ calls: [[view], [elements(['n1'])]], bind, over: { elementsHold: (call) => (call === 2 ? new Promise<void>(() => bind.expire?.()) : undefined) }, answer: answerOn('Never kept.', ['n1']) });
    expect(JSON.stringify(outcome)).not.toContain('Never kept.');
    const steps = stepsOf(r.events);
    expect(steps.map((step) => step?.outcome)).toEqual(['ok', 'failed']);
    expect(steps[1]?.cost).toMatchObject({ reads: 0, pages: 0, rows: 0 });
  });
});

describe('what a turn spent before a wait', () => {
  const settings = readAssistantSettings({});
  if (!settings.ok) throw new Error('the default settings are not valid');
  const turnWithWait = async (calls: readonly { name: string; args: Record<string, unknown> }[][]) => {
    const pending = createMemoryAssistantPendingStore();
    let model = fakeModel();
    for (const call of calls) model = model.respondWithTools([...call]);
    const final = model.respondWithTools([answerOn(`${V.title} A-1 is in view.`, ['n1'])]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model: final, maxCalls: 8, starter: productStarterOffer({ settings: () => settings.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }) }, pending, run: (continuing: boolean, asked: unknown) => ({ status: 'ok' as const, result: JSON.stringify(asked).includes('A-9') && !continuing ? heavyResult() : okResult() }) });
    const first = await answerOf(r.route.handler(r.request(VIEW_BODY)));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    const counters = (JSON.parse(Buffer.from(first.plan.split('.')[1] ?? '', 'base64url').toString('utf8')) as { counters: Record<string, number> }).counters;
    const after = await answerOf(r.route.handler(r.request({ ...VIEW_BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } })));
    return { counters, after, model: final };
  };
  const byId = { name: 'byId', args: { id: 'A-9' } };

  it('carries the starter steps and rows into the plan, so the turn that goes on counts them against its ceilings', async () => {
    const { counters } = await turnWithWait([[view], [elements(['n1'])], [byId]]);
    expect(counters.starterSteps).toBe(1);
    expect(counters.starterRows).toBe(1);
    expect(counters.steps).toBeGreaterThanOrEqual(2);
  });

  it('tells the model of an earlier read only when a starter read was made, and cites nothing from it', async () => {
    const without = await turnWithWait([[view], [byId]]);
    expect(without.counters.starterSteps).toBe(0);
    expect(JSON.stringify((without.model as { calls?: unknown }).calls)).not.toContain('not read again after the wait');
    const withRead = await turnWithWait([[view], [elements(['n1'])], [byId]]);
    expect(JSON.stringify((withRead.model as { calls?: unknown }).calls)).toContain('get_elements: not read again after the wait');
    const resumed = (withRead.model as { calls?: { messages: unknown[] }[] }).calls?.at(-1)?.messages ?? [];
    expect(JSON.stringify(resumed)).not.toMatch(/s\d: read of elements by key/u);
  });
});

describe('a starter read the size check takes back', () => {
  it('is never recorded as made, is not citable, and still counts against the turn\'s steps', async () => {
    const big = () => [withProperties('A-1', [{ key: 'note', dataClass: 'text', masked: false, value: 'long '.repeat(6000) }])];
    // the smallest input limit at which the view is read and the starter read is taken back
    let found: Awaited<ReturnType<typeof turnOf>> | undefined;
    for (let limit = 6000; limit <= 40000 && found === undefined; limit += 1000) {
      const tried = await turnOf({ calls: [[view], [elements(['n1'])]], second: big, over: { maxInputTokens: limit } });
      const value = (tried.outcome as { value?: { status?: string; reads?: { tool: string }[] } }).value;
      const steps = stepsOf(tried.r.events).filter((step) => step?.outcome === 'ok').map((step) => step?.tool);
      if (value?.reads?.some((read) => read.tool === 'view') === true && !value.reads.some((read) => read.tool === 'get_elements') && steps.includes('get_elements')) found = tried;
    }
    expect(found).toBeDefined();
    if (found === undefined) return;
    expect(stepsOf(found.r.events).map((step) => [step?.tool, step?.outcome])).toEqual([['view', 'ok'], ['get_elements', 'ok']]);
  });
});

/** The tool names the loop was offered, taken where the scripted model binds them. */
function offeredNames(model: ReturnType<typeof fakeModel>): string[][] {
  const sent: string[][] = [];
  const original = model.bindTools.bind(model);
  model.bindTools = ((tools: Parameters<typeof original>[0]) => {
    sent.push(tools.map((entry) => ('name' in entry ? String(entry.name) : '')).sort());
    return original(tools);
  }) as typeof model.bindTools;
  return sent;
}

describe('the tools the turn offers with the production starter offer', () => {
  const settings = readAssistantSettings({});
  if (!settings.ok) throw new Error('the default settings are not valid');
  const offer = () => productStarterOffer({ settings: () => settings.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined });

  it('is exactly the names of the allowlist with the starter tool, and the starter tool once', async () => {
    const model = fakeModel().respond(new AIMessage('Done.'));
    const sent = offeredNames(model);
    const r = await rig({ reply: VIEW, agent: { model, starter: offer() } });
    await answerOf(r.route.handler(r.request(VIEW_BODY)));
    const names = sent[0] ?? [];
    expect(names.filter((name) => !allowedToolNames(['get_elements']).includes(name))).toEqual([]);
    expect(names.filter((name) => name === 'get_elements')).toHaveLength(1);
    expect(names).toContain('view');
  });

  it('leaves the starter tool out where the folder has an intent of that name, and the intent runs', async () => {
    const model = fakeModel().respondWithTools([{ name: 'get_elements', args: { id: 'A-1' } }]).respond(new AIMessage('Done.'));
    const sent = offeredNames(model);
    const r = await rig({ reply: VIEW, agent: { model, starter: offer() }, intents: { get_elements: { parameters: ['id'], query: 'MATCH (n) WHERE n.id = $id RETURN n LIMIT 5' } } });
    await answerOf(r.route.handler(r.request(VIEW_BODY))).catch(() => undefined);
    expect((sent[0] ?? []).filter((name) => name === 'get_elements')).toHaveLength(1);
    expect(r.elementReads.filter((read) => JSON.stringify(read.refs).includes('A-1'))).toHaveLength(0);
    expect(r.runs.length).toBeGreaterThan(0);
  });

  it('is not offered a read where the gate cannot read elements for the scope', () => {
    const scope = { sourceId: 'demo', investigationId: 'inv-1', request: {} } as never;
    expect(offer().reads?.(scope)).toEqual([]);
    const withGate = { sourceId: 'demo', investigationId: 'inv-1', request: { readElements: async () => ({}) } } as never;
    expect(offer().reads?.(withGate)).toHaveLength(1);
  });
});
