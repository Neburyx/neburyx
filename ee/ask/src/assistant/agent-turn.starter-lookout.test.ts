import { AIMessage, fakeModel } from '@neburyx-kit/agent-kit/testing';
import { ExtensionRefusal, parseAuditDetail, type AuditEvent, type GraphNode } from '@neburyx/contracts';
import { STEP_ACTION } from '@neburyx/ee-assistant-agent';
import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { VIEW_BODY, V, answerOf, expandResult, nodeOf, ok, rig, sign, type RigOptions } from '../testing/assistant-rig.js';
import { createMemoryAssistantPendingStore } from './pending-store.js';
import { openedPayload } from './plan-token.js';
import { heavyResult, okResult } from '../testing/assistant-rig.js';
import { allowedToolNames } from '../testing/tool-allowlist.js';
import { productStarterOffer } from './starter-production.js';
import { readAssistantSettings } from './settings.js';
import { starterCounts, starterFinding, starterReadOf, type ElementsRead } from './starter-read.js';
import { listOf } from '../summary/core.js';
import { assembleResults } from './tool-answer.js';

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
  /** The nodes of the view's own read, when it is to differ from the default. */
  readonly first?: readonly GraphNode[];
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
      return reads === 1 ? [...(script.first ?? [nodeOf('A-1'), nodeOf('A-2')])] : script.second?.(refs) ?? [];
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
    expect(toolTexts(model, 'get_elements').join('\n')).toMatch(/n1 \|.*read by key: code: "ZX-77"/u);
    expect(JSON.stringify(outcome)).toContain('has the code ZX-77');
    // the view alone does not hold the value: the same answer without the read is not kept
    const without = await turnOf({ calls: [[view]], answer: answerOn(`${V.title} A-1 has the code ZX-77.`, ['n1']) });
    expect(JSON.stringify(without.outcome)).not.toContain('has the code ZX-77');
  });

  it('keeps the title of the line the view wrote, with its cut mark, when the read adds values', async () => {
    const titled: GraphNode = { ...nodeOf('A-1'), display: { title: 'Pat Example', type: V.anchor, truncated: { limit: 11 } } };
    const second = () => [withProperties('A-1', [{ key: 'code', dataClass: 'text', masked: false, value: 'ZX-77' }])];
    const { model } = await turnOf({ calls: [[view], [elements(['n1'])]], first: [titled, nodeOf('A-2')], second });
    const text = toolTexts(model, 'get_elements').join('\n');
    expect(text).toMatch(/n1 \|.*title: "?Pat Example/u);
    expect(text).toMatch(/n1 \|.*Pat Example.*11.*read by key/u);
    expect(text).not.toMatch(/title: "?A-1"?\b.*read by key/u);
  });

  it('is not refused with the view-first rule when the keys came from a product read and the view was never called', async () => {
    const { outcome, r } = await turnOf({ calls: [[{ name: 'byId', args: { id: 'A-1' } }], [elements(['r1'])]], answer: answerOn('The read of elements by key returned one element.', ['s2']) });
    expect(stepsOf(r.events).map((step) => step?.tool)).toEqual(['byId', 'get_elements']);
    expect(JSON.stringify(outcome)).toContain('returned one element');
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

  it('counts what a product read took against the same allowance: a starter call that no longer fits is refused before any read', async () => {
    const { r } = await turnOf({ calls: [[{ name: 'byId', args: { id: 'A-1' } }], [elements(['r1'])]], rowsAllowed: 1, over: { loopRows: 1 } });
    expect(stepsOf(r.events).map((step) => [step?.outcome, step?.ceiling])).toEqual([['ok', undefined], ['over-ceiling', 'run-rows']]);
    expect(r.elementReads).toHaveLength(0);
  });

  it('admits a product read while rows remain after a starter read, as in the other order, and refuses the next call of either kind once the allowance is spent', async () => {
    const { r } = await turnOf({ calls: [[view], [elements(['n1'])], [{ name: 'byId', args: { id: 'A-1' } }], [elements(['n1'])]], rowsAllowed: 4, over: { loopRows: 4 } });
    const steps = stepsOf(r.events).map((step) => [step?.tool, step?.outcome, step?.ceiling]);
    expect(steps.slice(0, 3)).toEqual([['view', 'ok', undefined], ['get_elements', 'ok', undefined], ['byId', 'ok', undefined]]);
    expect(steps[3]?.[1]).toBe('over-ceiling');
  });

  it('gives the model the dispatch\'s sentence for a ceiling refusal and reads nothing for a smaller call queued behind it', async () => {
    const { r, model } = await turnOf({ calls: [[view], [elements(['n1', 'n2']), elements(['n1'])]], rowsAllowed: 1 });
    const steps = stepsOf(r.events);
    expect(steps.map((step) => [step?.outcome, step?.ceiling])).toEqual([['ok', undefined], ['over-ceiling', 'rows'], ['over-ceiling', 'rows']]);
    expect(r.elementReads).toHaveLength(1);
    expect(JSON.stringify((model as { calls?: unknown }).calls)).toContain('Not run: the rows limit of this turn was reached.');
  });

  it('refuses a call that names more keys than the references the settings allow, below the tool maximum', async () => {
    const { r } = await turnOf({ calls: [[view], [elements(['n1', 'n2', 'n1'])]], env: { NEBURYX_ASSISTANT_MAX_REFERENCES: '2' } });
    expect(stepsOf(r.events).map((step) => step?.outcome)).toEqual(['ok', 'invalid-arguments']);
    expect(r.elementReads).toHaveLength(1);
  });
});

describe('the steps of the closed audit', () => {
  it('count a starter step as any other', async () => {
    const { r } = await turnOf({ calls: [[view], [elements(['n1'])]] });
    const closed = r.events.map((event) => JSON.stringify(event.detail)).filter((detail) => /"steps":\d/u.test(detail) && !detail.includes('"step":'));
    expect(closed.length).toBeGreaterThan(0);
    expect(closed.some((detail) => /"steps":2\b/u.test(detail))).toBe(true);
  });
});

describe('the lines of a read, as typed evidence', () => {
  const read = (over: Partial<ElementsRead> = {}): ElementsRead => ({ kind: 'elements', listed: listOf([]), notRead: [], partial: false, unlisted: 0, ...over });
  it('label the shown figure exact and give it a count entry, also when something was left out', () => {
    expect(starterFinding(read())).toBe('0 shown · exact');
    expect(starterCounts(read(), 's1')).toEqual([{ key: 's1', label: { quality: 'exact', value: 0, scope: 'page' } }]);
    const partial = read({ partial: true, notRead: [{ code: 'not-available', count: { quality: 'exact', value: 2, scope: 'input' } }] });
    expect(starterFinding(partial)).toBe('0 shown · partial · exact · 2 not yet retrieved (not available) · exact');
  });
  it.each([
    ['exact', '2 not yet retrieved (not available) · exact'],
    ['estimated', '~ 2 not yet retrieved (not available) · estimated'],
    ['lowerBound', '≥ 2 not yet retrieved (not available) · lower bound'],
  ] as const)('label what was not read with its own quality and keep it as an entry of that quality: %s', (quality, phrase) => {
    const partial = read({ partial: true, notRead: [{ code: 'not-available', count: { quality, value: 2, scope: 'input' } }] });
    expect(starterFinding(partial)).toContain(phrase);
    expect(starterCounts(partial, 's1')).toContainEqual({ key: 's1', label: { quality, value: 2, scope: 'input' }, ...(quality === 'exact' ? {} : { phrase: phrase.split(' not yet')[0] }) });
  });
  it('state an unknown count as unknown with no number, and keep separate omissions separate, each with its own quality and scope', () => {
    const unknown = read({ partial: true, notRead: [{ code: 'x', count: { quality: 'unknown' } }] });
    expect(starterFinding(unknown)).toContain('not yet retrieved (x): count unknown');
    expect(starterCounts(unknown, 's1')).toContainEqual({ key: 's1', label: { quality: 'unknown', scope: 'not-retrieved' } });
    const mixed = read({ partial: true, notRead: [{ code: 'a', count: { quality: 'estimated', value: 2, scope: 'input' } }, { code: 'b', count: { quality: 'lowerBound', value: 3, scope: 'members' } }] });
    const line = starterFinding(mixed);
    expect(line).toContain('~ 2 not yet retrieved (a) · estimated');
    expect(line).toContain('≥ 3 not yet retrieved (b) · lower bound');
    expect(line).not.toContain('5');
    expect(starterCounts(mixed, 's1').map((count) => count.label)).toEqual([{ quality: 'exact', value: 0, scope: 'page' }, { quality: 'estimated', value: 2, scope: 'input' }, { quality: 'lowerBound', value: 3, scope: 'members' }]);
  });
  it('have an entry for every figure of the line', () => {
    const mixed = read({ partial: true, notRead: [{ code: 'a', count: { quality: 'exact', value: 4, scope: 'input' } }, { code: 'b', count: { quality: 'lowerBound', value: 3, scope: 'members' } }] });
    const figures = [...starterFinding(mixed).matchAll(/[~≥]?\s?\d[\d,]*/gu)].map((match) => match[0].replace(/[~≥\s]/gu, ''));
    const entries = starterCounts(mixed, 's1').map((count) => ('value' in count.label ? String(count.label.value) : ''));
    for (const value of figures) expect(entries).toContain(value);
  });
  const result = (retrieved: unknown, notRetrieved: unknown, uncounted = 0): string => JSON.stringify({ status: 'ok', output: { nodes: [{ ref: { sourceId: 's', entityType: 'T', stableId: 'a' }, values: [] }], edges: [] }, citations: [], coverage: { scope: 'input', retrieved, notRetrieved, uncounted } });
  it.each([
    ['exact', { quality: 'exact', value: 4, scope: 'input' }, 'relationships retrieved: 4 · exact'],
    ['estimated', { quality: 'estimated', value: 4, scope: 'input' }, 'relationships retrieved: ~ 4 · estimated'],
    ['lowerBound', { quality: 'lowerBound', value: 4, scope: 'input' }, 'relationships retrieved: ≥ 4 · lower bound'],
    ['unknown', { quality: 'unknown', scope: 'input' }, 'relationships retrieved: count unknown'],
  ] as const)('carry the coverage of a parsed result, with its quality, from the result to the line and to the checker\'s counts: %s', (quality, retrieved, phrase) => {
    const read = starterReadOf(result(retrieved, { quality: 'lowerBound', value: 9, scope: 'not-retrieved' }, 2));
    expect(read).toBeDefined();
    if (read === undefined) return;
    const assembled = assembleResults([{ tool: 'get_elements', label: 'Get elements', starter: read }]).assembled;
    const line = assembled.lines.get('s1') ?? '';
    expect(line).toContain(phrase);
    expect(line).toContain('relationships not yet retrieved: ≥ 9 · lower bound');
    expect(line).toContain('2 loaded entities not counted');
    const own = (assembled.counts ?? []).filter((count) => count.key === 's1');
    expect(own.map((count) => count.label)).toContainEqual(quality === 'unknown' ? { quality, scope: 'input' } : { quality, value: 4, scope: 'input' });
    expect(own.map((count) => count.label)).toContainEqual({ quality: 'lowerBound', value: 9, scope: 'not-retrieved' });
    // every figure the line writes has an entry
    for (const figureText of line.replace(/^s\d+/u, '').matchAll(/\d[\d,]*/gu)) expect(own.map((count) => ('value' in count.label ? String(count.label.value) : ''))).toContain(figureText[0].replace(/,/gu, ''));
  });
  it('say who masked a value the result only marks as masked', () => {
    const masked = JSON.stringify({ status: 'ok', output: { nodes: [{ ref: { sourceId: 's', entityType: 'T', stableId: 'a' }, values: [{ key: 'name', state: 'masked' }] }], edges: [] }, citations: [], coverage: { scope: 'input', retrieved: { quality: 'exact', value: 1, scope: 'input' }, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 } });
    const propertyOf = (read: ReturnType<typeof starterReadOf>) => [...(read as ElementsRead).listed.values()][0]?.node?.properties[0];
    expect(propertyOf(starterReadOf(masked, 'policy'))).toMatchObject({ key: 'name', masked: true, maskedBy: 'policy' });
    expect(propertyOf(starterReadOf(masked))).toMatchObject({ maskedBy: 'request' });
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

describe('the evidence of a request is the one the model held when it made it', () => {
  const sentence = 'The read of byId returned 1 match (exact).';
  const byId = { name: 'byId', args: { id: 'A-1' } };
  it('keeps a citation of the line of a product read once the model has seen it, and removes it in the reply that made the read', async () => {
    const later = await turnOf({ calls: [[view], [byId]], answer: answerOn(sentence, ['s1']) });
    expect(JSON.stringify(later.outcome)).toContain('The read of byId returned 1 match');
    const same = await turnOf({ calls: [[view], [byId, answerOn(sentence, ['s1'])]] });
    expect(JSON.stringify(same.outcome)).not.toContain('The read of byId returned');
  });

  const bigNote = () => [withProperties('A-1', [{ key: 'note', dataClass: 'text', masked: false, value: 'long '.repeat(6000) }])];
  const bigRun = () => {
    const base = expandResult();
    if (base.templateId !== 'expand') throw new Error('an expansion');
    return { ...base, result: { ...base.result, nodes: base.result.nodes.map((node) => ({ ...node, properties: [{ key: 'note', dataClass: 'text', masked: false, value: 'long '.repeat(6000) }] })) } } as typeof base;
  };
  const nView = answerOn(`${V.title} A-2 is in view.`, ['n2']);
  // the rollback at once of a read whose result does not fit must leave what the sent request held as it was: a view the same reply read is not evidence of that request
  it.each([
    ['a product read', (): Script => ({ calls: [[view, { name: 'byId', args: { id: 'A-1' } }, nView]], second: bigNote, over: { run: () => ({ status: 'ok' as const, result: bigRun() }) } }), 'byId'],
    ['a starter read', (): Script => ({ calls: [[{ name: 'byId', args: { id: 'A-1' } }], [view, elements(['r1']), nView]], second: bigNote }), 'get_elements'],
  ] as const)('never accepts the view a reply read itself when the size check rolls back %s of that reply at once', async (_name, script, tool) => {
    let rolledBack = 0;
    for (let limit = 5000; limit <= 20000; limit += 500) {
      const scripted = script();
      const tried = await turnOf({ ...scripted, over: { ...scripted.over, maxInputTokens: limit } });
      const steps = stepsOf(tried.r.events).filter((step) => step?.outcome === 'ok').map((step) => step?.tool);
      const value = (tried.outcome as { value?: { status?: string; reads?: { tool: string }[]; blocks?: unknown } }).value;
      if (steps.includes(tool) && !(value?.reads ?? []).some((read) => read.tool === tool) && steps.includes('view' as never) === (tool === 'get_elements' || tool === 'byId')) rolledBack += 1;
      expect(JSON.stringify(tried.outcome)).not.toContain('A-2 is in view.');
    }
    expect(rolledBack).toBeGreaterThan(0);
  }, 120_000);

  it('does not let an earlier starter read open the door to an unseen product result in the same reply', async () => {
    const { outcome } = await turnOf({ calls: [[view], [elements(['n1'])], [byId, answerOn(sentence, ['s2'])]] });
    expect(JSON.stringify(outcome)).not.toContain('The read of byId returned');
  });
});

describe('a read the turn\'s time stops while it is in the gate', () => {
  it('is recorded as one failed step with no cost, and no result reaches the answer (the cancel of the request, and a call made after it, are in the dispatch suite)', async () => {
    const bind: { expire?: () => void } = {};
    const { r, outcome } = await turnOf({ calls: [[view], [elements(['n1'])]], bind, over: { elementsHold: (call) => (call === 2 ? new Promise<void>(() => bind.expire?.()) : undefined) }, answer: answerOn('Never kept.', ['n1']) });
    expect(JSON.stringify(outcome)).not.toContain('Never kept.');
    const steps = stepsOf(r.events);
    expect(steps.map((step) => step?.outcome)).toEqual(['ok', 'deadline']);
    expect(steps[1]?.cost).toMatchObject({ reads: 0, pages: 0, rows: 0 });
  });
});

describe('what a turn spent before a wait', () => {
  const settings = readAssistantSettings({});
  if (!settings.ok) throw new Error('the default settings are not valid');
  const turnWithWait = async (calls: readonly { name: string; args: Record<string, unknown> }[][], over: RigOptions = {}, finalText = `${V.title} A-1 is in view.`) => {
    const pending = createMemoryAssistantPendingStore();
    let model = fakeModel();
    for (const call of calls) model = model.respondWithTools([...call]);
    const final = model.respondWithTools([answerOn(finalText, ['n1'])]).respond(new AIMessage('Done.'));
    const r = await rig({ reply: VIEW, agent: { model: final, maxCalls: 8, starter: productStarterOffer({ settings: () => settings.settings, durable: () => ({ record: async () => undefined }), rowsAllowed: () => undefined }) }, pending, ...over, run: (continuing: boolean, asked: unknown) => ({ status: 'ok' as const, result: JSON.stringify(asked).includes('A-9') && !continuing ? heavyResult() : okResult() }) });
    const first = await answerOf(r.route.handler(r.request(VIEW_BODY)));
    if (first.status !== 'confirmation') throw new Error('not waiting');
    const counters = (JSON.parse(openedPayload(sign, first.plan.split('.')[1] ?? '')) as { counters: Record<string, number> }).counters;
    const after = await answerOf(r.route.handler(r.request({ ...VIEW_BODY, confirmation: { pendingId: first.pendingId, plan: first.plan, decision: 'confirm' } })));
    return { counters, after, model: final, r };
  };
  const byId = { name: 'byId', args: { id: 'A-9' } };

  it('carries the starter steps and rows into the plan, so the turn that goes on counts them against its ceilings', async () => {
    const { counters } = await turnWithWait([[view], [elements(['n1'])], [byId]]);
    expect(counters.starterSteps).toBe(1);
    expect(counters.starterRows).toBe(1);
    expect(counters.steps).toBeGreaterThanOrEqual(2);
  });

  it('counts the steps spent before the wait against the limit of the turn that goes on: a starter call after the confirmation runs once and the next is refused with the run steps ceiling', async () => {
    const { after, r } = await turnWithWait([[view], [elements(['n1'])], [byId], [elements(['n1'])], [elements(['n1'])]], { loopSteps: 4 });
    expect(after.status).toBeDefined();
    const steps = stepsOf(r.events).map((step) => [step?.tool, step?.outcome, step?.ceiling]);
    expect(steps.at(-1)).toEqual(['get_elements', 'over-ceiling', 'run-steps']);
    expect(steps.filter((step) => step[0] === 'get_elements' && step[1] === 'ok')).toHaveLength(2);
  });

  it('saves the whole spend in the plan, and a smaller replay after the wait gives no row back: the starter call after the confirmation is refused for the rows spent before it', async () => {
    const { counters, after, r } = await turnWithWait([[view], [elements(['n1'])], [byId], [elements(['n1'])]], { loopRows: 5 });
    expect(counters.spentSteps).toBeGreaterThanOrEqual(2);
    expect(counters.spentRows).toBe(3);
    expect(after.status).toBeDefined();
    const last = stepsOf(r.events).at(-1);
    expect([last?.tool, last?.outcome]).toEqual(['get_elements', 'over-ceiling']);
    expect(['rows', 'run-rows']).toContain(last?.ceiling);
  });

  it('cannot cite after the wait a fact only the earlier starter read held', async () => {
    let reads = 0;
    const readNodes = () => {
      reads += 1;
      return reads === 2 ? [withProperties('A-1', [{ key: 'code', dataClass: 'text', masked: false, value: 'ZX-77' }]), nodeOf('A-2')] : [nodeOf('A-1'), nodeOf('A-2')];
    };
    const { after } = await turnWithWait([[view], [elements(['n1'])], [byId]], { readNodes }, `${V.title} A-1 has the code ZX-77.`);
    expect(JSON.stringify(after)).not.toContain('has the code ZX-77');
  });

  it('tells the model of an earlier read only when a starter read was made, and cites nothing from it', async () => {
    const without = await turnWithWait([[view], [byId]]);
    expect(without.counters.starterSteps).toBe(0);
    expect(JSON.stringify((without.model as { calls?: unknown }).calls)).not.toContain('not read again after the wait');
    const withRead = await turnWithWait([[view], [elements(['n1'])], [byId]]);
    expect(JSON.stringify((withRead.model as { calls?: unknown }).calls)).toContain('get_elements, find_cycles, rank_and_group: not read again after the wait');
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

  it('is exactly the list without the starter offer, with the starter tools added once each', async () => {
    const listOf = async (starter: ReturnType<typeof offer> | undefined) => {
      const model = fakeModel().respond(new AIMessage('Done.'));
      const sent = offeredNames(model);
      const r = await rig({ reply: VIEW, agent: { model, ...(starter === undefined ? {} : { starter }) } });
      await answerOf(r.route.handler(r.request(VIEW_BODY)));
      return sent[0] ?? [];
    };
    const without = await listOf(undefined);
    const withOffer = await listOf(offer());
    // the production offer adds get_elements and, with the investigation's reader and no roles mapped, the two analysis tools that need none
    const starter = ['get_elements', 'find_cycles', 'rank_and_group'];
    expect(withOffer).toEqual([...without, ...starter].sort());
    expect(withOffer.filter((name) => !allowedToolNames(starter).includes(name))).toEqual([]);
    expect(without).toContain('view');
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
    const readElements = async () => ({});
    const reads = (request: object, investigationId?: string) => offer().reads?.({ sourceId: 'demo', ...(investigationId === undefined ? {} : { investigationId }), request } as never);
    expect(reads({}, 'inv-1')).toEqual([]);
    expect(reads({ readElements }, 'inv-1')).toEqual([]);
    expect(reads({ readElements, askSourceReadable: async () => undefined }, 'inv-1')).toEqual([]);
    expect(reads({ readElements, askSourceReadable: async () => undefined, investigationReadable: async () => undefined }, 'inv-1')).toHaveLength(1);
    expect(reads({ readSourceElements: readElements, askSourceReadable: async () => undefined })).toHaveLength(1);
  });
});
