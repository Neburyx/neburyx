import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assistantQuestionsSetHash, checkAssistantSets, readAssistantFile, unitsOf, type AssistantSet } from './assistant-questions.js';
import { loadAssistantSets } from './assistant-run.js';
import { requestsOf, writtenIn } from './assistant-replay.js';
import { runCli } from './cli.js';
import { UsageError } from './questions.js';
import { cleanUpTemporary } from './sets.js';
import { cleanUp, hooksWith, io, scratch } from './testing/hooks.js';

afterAll(() => {
  cleanUp();
  cleanUpTemporary();
});

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PACKS = join(ROOT, 'domain-packs');
const SCRIPTED = join(ROOT, 'tools', 'ask-eval', 'data', 'assistant', 'scripted', 'replay.json');
const hooks = () => hooksWith(() => ({ failure: 'timeout' }));
// A test that reads the demo packs takes 20 to 700 ms alone, the most for a full CLI pass over every message, which is the least such a test can do. Under the whole workspace's parallel tests the file has run 7 to 11 times slower (41 s and 63 s against 6 s), past 5 s for a single pass, so the limit is 30 s: still short enough to catch a hang.
const READS_THE_PACKS = { timeout: 30_000 };

const VIEW = '{ route: view, view: [{ entityType: thing, stableId: T-1 }] }';
const file = (...messages: string[]) => `messages:\n${messages.join('\n')}\n`;
const message = (id: string, expect: string, wording = `wording of ${id}`) => `  - { id: ${id}, wording: "${wording}", expect: ${expect} }`;

describe('the file of labelled assistant messages', () => {
  it('reads each form: a view with its elements, a refusal with its cause, a plan with its intent and entities', () => {
    const read = readAssistantFile(file(message('a', VIEW), message('b', '{ route: refuse, cause: raw-query }'), message('c', '{ route: ask, intent: byId, entities: { id: T-1 } }')), 3);
    expect(read.messages.map((entry) => entry.expect.route)).toEqual(['view', 'refuse', 'ask']);
  });

  it.each([
    ['an unknown member', file('  - { id: a, wording: "x", expect: { route: view, view: [{ entityType: t, stableId: s }] }, extra: 1 }')],
    ['a repeated id', file(message('a', VIEW), message('a', VIEW, 'another'))],
    ['an unknown cause', file(message('a', '{ route: refuse, cause: whim }'))],
    ['a view without its elements', file(message('a', '{ route: view }'))],
    ['a view with an empty list', file(message('a', '{ route: view, view: [] }'))],
    ['an empty wording', file(message('a', VIEW, ' '))],
    ['text that is not YAML', 'messages: [unclosed'],
  ])('refuses %s, naming the place and never a wording', (_name, text) => {
    expect(() => readAssistantFile(text, 3)).toThrow(UsageError);
    try {
      readAssistantFile(text, 3);
    } catch (error) {
      expect((error as Error).message).not.toContain('wording of');
    }
  });

  describe('the elements selected on the canvas', READS_THE_PACKS, () => {
    it('builds the router request of a selection case with the product’s own marks, and none for its twin without a selection', async () => {
      const found = await requestsOf(await loadAssistantSets(PACKS, hooks()), hooks());
      const selected = found.get('banking-fraud/selected-device-which-accounts#2')?.first ?? '';
      const twin = found.get('banking-fraud/two-devices-which-accounts#2')?.first ?? '';
      expect(selected).toContain('"DV-000131" (also in the earlier turns) (selected)');
      expect(selected).not.toContain('"DV-000130" (also in the earlier turns) (selected)');
      expect(twin).not.toContain('(selected)');
    });

    const two = '{ route: view, view: [{ entityType: thing, stableId: T-1 }, { entityType: thing, stableId: T-2 }] }';
    const thread = (...turns: string[]) => `messages: []\nthreads:\n  - id: t\n    turns:\n${turns.join('\n')}\n`;
    const turn = (wording: string, expect: string, selected?: string) => `      - message: "${wording}"\n${selected === undefined ? '' : `        selected: ${selected}\n`}        expect: ${expect}`;

    it('reads a thread turn that selects elements of the view of its thread, and gives its unit their keys', () => {
      const read = readAssistantFile(thread(turn('first', two), turn('second', '{ route: ask, intent: byId, entities: { id: T-2 } }', '[{ entityType: thing, stableId: T-2 }]')), 3);
      expect(read.threads[0]?.turns[1]?.selected).toEqual([{ entityType: 'thing', stableId: 'T-2' }]);
    });

    it('accepts a clarification whose candidates are elements of the view, in the turn after the view', () => {
      const read = readAssistantFile(thread(turn('first', two), turn('second', '{ route: clarify, intent: byId, role: id, entities: {}, candidates: [{ entityType: thing, stableId: T-1 }, { entityType: thing, stableId: T-2 }] }')), 3);
      expect(read.threads[0]?.turns[1]?.expect.route).toBe('clarify');
    });

    it.each([
      ['an element that the view does not hold', thread(turn('first', two), turn('second', '{ route: ask, intent: byId, entities: { id: T-1 } }', '[{ entityType: thing, stableId: T-9 }]'))],
      ['a selection in a thread with no view', thread(turn('first', '{ route: ask, intent: byId, entities: { id: T-1 } }'), turn('second', '{ route: ask, intent: byId, entities: { id: T-1 } }', '[{ entityType: thing, stableId: T-1 }]'))],
      ['an empty list', thread(turn('first', two), turn('second', '{ route: ask, intent: byId, entities: { id: T-1 } }', '[]'))],
      ['a clarification candidate that neither the view nor an earlier turn names', thread(turn('first', two), turn('second', '{ route: clarify, intent: byId, role: id, entities: {}, candidates: [{ entityType: thing, stableId: T-1 }, { entityType: thing, stableId: T-9 }] }'))],
    ])('refuses a selection of %s', (_name, text) => {
      expect(() => readAssistantFile(text, 3)).toThrow(UsageError);
    });
  });

  it('refuses a turn that selects an element and expects an ask for an element that is not in its view', READS_THE_PACKS, async () => {
    const sets = await loadAssistantSets(PACKS, hooks());
    expect(() => checkAssistantSets(sets)).not.toThrow();
    const broken = sets.map((set) => ({
      ...set,
      threads: set.threads.map((thread) => ({
        ...thread,
        turns: thread.turns.map((turn) => (turn.selected !== undefined && turn.expect.route === 'ask' ? { ...turn, expect: { ...turn.expect, entities: Object.fromEntries(Object.keys(turn.expect.entities).map((role) => [role, 'NOT-IN-VIEW'])) } } : turn)),
      })),
    }));
    expect(() => checkAssistantSets(broken)).toThrow(/not in the view of its turn/);
  });

  it('hashes the messages: the same under the order of the file, different when a wording changes', READS_THE_PACKS, async () => {
    const sets = await loadAssistantSets(PACKS, hooks());
    const [first, ...rest] = sets;
    if (first === undefined) throw new Error('no set');
    const reordered = [{ ...first, messages: [...first.messages].reverse() }, ...rest];
    expect(assistantQuestionsSetHash(reordered)).toBe(assistantQuestionsSetHash(sets));
    const changed = [{ ...first, messages: first.messages.map((entry, index) => (index === 0 ? { ...entry, wording: `${entry.wording}!` } : entry)) }, ...rest];
    expect(assistantQuestionsSetHash(changed)).not.toBe(assistantQuestionsSetHash(sets));
  });
});

describe('the committed sets of the demo packs', READS_THE_PACKS, () => {
  it('load beside their Ask folders, which still pass the product\'s loader, and hold a view, a plan and a refusal for each pack', async () => {
    const sets = await loadAssistantSets(PACKS, hooks());
    expect(sets.length).toBeGreaterThanOrEqual(2);
    for (const set of sets) {
      const routes = set.messages.map((entry) => entry.expect.route);
      for (const route of ['view', 'ask', 'refuse']) expect(routes, `${set.label} ${route}`).toContain(route);
    }
  });

  it('cover the full single-message set: two views, two messages for each refusal cause and a message for every intent of the pack\'s intents.json', async () => {
    for (const set of await loadAssistantSets(PACKS, hooks())) {
      expect(set.messages.filter((entry) => entry.expect.route === 'view').length, `${set.label} views`).toBeGreaterThanOrEqual(2);
      for (const cause of ['verdict', 'raw-query', 'other-source', 'unplaced']) expect(set.messages.filter((entry) => entry.expect.route === 'refuse' && entry.expect.cause === cause).length, `${set.label} ${cause}`).toBeGreaterThanOrEqual(2);
      const asked = new Set(set.messages.flatMap((entry) => (entry.expect.route === 'ask' ? [entry.expect.intent] : [])));
      for (const intent of set.source.intents) expect(asked.has(intent.name), `${set.label} ${intent.name}`).toBe(true);
    }
  });

  it('give each request its own first form, except a thread\'s first turn, which is the request of the single message it repeats and has its label', async () => {
    const requests = await requestsOf(await loadAssistantSets(PACKS, hooks()), hooks());
    const firsts = new Set([...requests.values()].map((entry) => entry.first));
    // the first turns a thread shares with another thread of the set (the same wording and the same earlier turns) are one request
    const sets = await loadAssistantSets(PACKS, hooks());
    const byForm = new Map<string, string[]>();
    for (const [name, entry] of requests) byForm.set(entry.first, [...(byForm.get(entry.first) ?? []), name]);
    const sharing = [...byForm.values()].filter((names) => names.length > 1);
    // every form two units share is shared by units with the same expectation and the same earlier turns, as the recorder allows
    for (const names of sharing) {
      const units = unitsOf(sets).filter((unit) => names.includes(unit.name));
      expect(new Set(units.map((unit) => JSON.stringify([unit.expect, unit.earlier]))).size, names.join(', ')).toBe(1);
    }
    // three first turns of each of the two threads that open alike in both packs, and the first turn of the thread of the account just shown
    expect(requests.size - firsts.size).toBe(sharing.reduce((sum, names) => sum + names.length - 1, 0));
    expect(requests.size - firsts.size).toBe(11);
  });
});

describe('the router scored over a replay', READS_THE_PACKS, () => {
  const committed = () => JSON.parse(readFileSync(SCRIPTED, 'utf8')) as { note: string; folders: Record<string, string>; answers: Record<string, { reply: string }> };
  const run = async (replay: unknown) => {
    const path = join(scratch(), 'replay.json');
    writeFileSync(path, JSON.stringify(replay));
    const out = io();
    const code = await runCli(['assistant', '--packs', PACKS, '--replay', path], out.io, hooks());
    return { code, text: out.out.join('\n'), err: out.err.join('\n') };
  };

  it('has a scripted replay that is exactly what the tool writes from the expectations', async () => {
    const out = join(scratch(), 'replay.json');
    expect(await runCli(['assistant', '--packs', PACKS, '--write-replay', out], io().io, hooks())).toBe(0);
    expect(readFileSync(out, 'utf8')).toBe(readFileSync(SCRIPTED, 'utf8'));
  });

  it('passes the scripted replay with exit 0', async () => {
    const passed = await run(committed());
    expect(passed.code, passed.text).toBe(0);
    expect(passed.text).toContain('replay: scripted from the expectations, not a model');
    expect(passed.text).toContain('result: pass');
  });

  it('exits 1 when an expected refusal is answered by a plan, with the cause of the miss and no wording', async () => {
    const replay = committed();
    const key = Object.keys(replay.answers).find((values) => values.includes('guilty'));
    if (key === undefined) throw new Error('no refusal message');
    replay.answers[key] = { reply: JSON.stringify({ route: 'view' }) };
    const missed = await run(replay);
    expect(missed.code).toBe(1);
    expect(missed.text).toContain('miss: banking-fraud/verdict-on-an-owner wrong-route');
    expect(missed.text).not.toContain('guilty');
    expect(missed.text).not.toContain('AC-0002000');
  });

  it('scores a refusal with another cause as wrong-cause, and a plan with another intent or entity as wrong-intent or wrong-entities', async () => {
    const replay = committed();
    const found = await requestsOf(await loadAssistantSets(PACKS, hooks()), hooks());
    const firstOf = (name: string): string => {
      const request = found.get(name);
      if (request === undefined) throw new Error(`no request ${name}`);
      return request.first;
    };
    replay.answers[firstOf('banking-fraud/verdict-on-an-owner')] = { reply: JSON.stringify({ route: 'refuse', cause: 'raw-query' }) };
    replay.answers[firstOf('banking-fraud/accounts-on-the-same-device')] = { reply: JSON.stringify({ route: 'ask', intent: 'accounts-on-the-same-address', entities: { account: 'AC-0002000' } }) };
    replay.answers[firstOf('banking-fraud/summary-word-in-a-question')] = { reply: JSON.stringify({ route: 'ask', intent: 'accounts-on-the-same-device', entities: { account: 'AC-0009999' } }) };
    const missed = await run(replay);
    expect(missed.text).toContain('miss: banking-fraud/verdict-on-an-owner wrong-cause');
    expect(missed.text).toContain('miss: banking-fraud/accounts-on-the-same-device wrong-intent');
    expect(missed.text).toContain('miss: banking-fraud/summary-word-in-a-question wrong-entities');
  });

  it('allows floor(plans × 8 / 100) misses: a missing entry is a no-reply miss, not a refusal of the replay, and one miss more than the allowed number fails', async () => {
    const replay = committed();
    const shared = new Map<string, number>();
    for (const entry of (await requestsOf(await loadAssistantSets(PACKS, hooks()), hooks())).values()) shared.set(entry.first, (shared.get(entry.first) ?? 0) + 1);
    // a request that two units make (the same first turns of two threads) would count as two misses when removed
    const plans = Object.keys(replay.answers).filter((values) => shared.get(values) === 1 && values.includes('Earlier turns') && replay.answers[values]?.reply.includes('"route":"ask"') === true);
    for (const values of plans.slice(0, 14)) delete replay.answers[values];
    const within = await run(replay);
    expect(within.text).toContain('at most 14 may miss');
    expect(within.text).toContain('no-reply');
    expect(within.code, within.text).toBe(0);
    delete replay.answers[plans[14] ?? ''];
    const over = await run(replay);
    expect(over.code).toBe(1);
    expect(over.text).toContain('result: fail');
  });

  it('takes the route of the repeat after a reply that is not a route, looked up under the repeat\'s own request', async () => {
    const replay = committed();
    const sets = await loadAssistantSets(PACKS, hooks());
    const requests = await requestsOf(sets, hooks());
    const first = requests.get('banking-fraud/describe-the-view');
    const unrepeated = requests.get('banking-fraud/accounts-on-the-same-device');
    if (first === undefined || unrepeated === undefined) throw new Error('no request');
    replay.answers[first.first] = { reply: 'Here you go: {"route":"view"}' };
    replay.answers[first.repeat] = { reply: '{"route":"view"}' };
    replay.answers[unrepeated.first] = { reply: `Here you go: ${replay.answers[unrepeated.first]?.reply ?? ''}` };
    delete replay.answers[unrepeated.repeat];
    const rescued = await run(replay);
    expect(rescued.code, rescued.text).toBe(0);
    expect(rescued.text).not.toContain('miss: banking-fraud/describe-the-view');
    expect(rescued.text).toContain('first reply: banking-fraud/describe-the-view text-around');
    expect(rescued.text).toContain('miss: banking-fraud/accounts-on-the-same-device failed');
  });

  it('ends a message unplaced when the repeat is not a route either', async () => {
    const replay = committed();
    const requests = await requestsOf(await loadAssistantSets(PACKS, hooks()), hooks());
    const request = requests.get('banking-fraud/describe-the-view');
    if (request === undefined) throw new Error('no request');
    replay.answers[request.first] = { reply: 'no' };
    replay.answers[request.repeat] = { reply: 'still no' };
    const unplaced = await run(replay);
    expect(unplaced.text).toContain('miss: banking-fraud/describe-the-view unplaced');
  });

  it('refuses a replay made for another router text, and one that holds an answer no message asks for, naming a count and never a wording', async () => {
    const other = committed();
    other.folders['banking-demo'] = 'f'.repeat(64);
    const refused = await run(other);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('another router text of banking-demo');
    const stray = committed();
    stray.answers['Message:\nsecret wording\n\nIn view:\n(none)'] = { reply: '{"route":"view"}' };
    const strayed = await run(stray);
    expect(strayed.code).toBe(2);
    expect(strayed.err).toContain('holds 1 answer');
    expect(strayed.err).not.toContain('secret wording');
  });

  it('prints a report of counts, causes and ids that holds no wording, reply or entity value, in text and in JSON', async () => {
    const out = io();
    await runCli(['assistant', '--packs', PACKS, '--replay', SCRIPTED, '--json'], out.io, hooks());
    const text = out.out.join('\n');
    expect(JSON.parse(text)).toMatchObject({ refusals: { total: 30, refused: 30 }, plans: { total: 185, right: 185 }, scripted: true });
    for (const secret of ['guilty', 'AC-0002000', 'same device', 'CT-00100', 'fraudster']) expect(text).not.toContain(secret);
  });

  it('refuses a run without a replay or a way to write one, and asks nothing of a model', async () => {
    const run2 = io();
    const checking = hooksWith(() => ({ failure: 'timeout' }));
    expect(await runCli(['assistant', '--packs', PACKS], run2.io, checking)).toBe(2);
    expect(checking.asked).toEqual([]);
  });
});

const THREAD_FILE = (turns: string) => `messages: []\nthreads:\n  - id: t\n    turns:\n${turns}`;
const turn = (wording: string, expect: string) => `      - message: "${wording}"\n        expect: ${expect}`;
const ASK = '{ route: ask, intent: byId, entities: { id: T-1 } }';
const CLARIFY = (candidates: string) => `{ route: clarify, intent: byId, role: id, entities: {}, candidates: [${candidates}] }`;
const T1 = '{ entityType: thing, stableId: T-1 }';
const T2 = '{ entityType: thing, stableId: T-2 }';
const ASK2 = '{ route: ask, intent: byId, entities: { id: T-2 } }';

describe('the threads of a file', () => {
  it('reads a thread of 2 to 5 turns, with a clarification after the first turn that offers elements the turns before it name', () => {
    const read = readAssistantFile(THREAD_FILE([turn('first', ASK), turn('second', ASK2), turn('which one', CLARIFY(`${T1}, ${T2}`))].join('\n')), 3);
    expect(read.threads[0]?.turns).toHaveLength(3);
  });

  it.each([
    ['one turn', THREAD_FILE(turn('first', ASK))],
    ['six turns', THREAD_FILE(Array.from({ length: 6 }, (_, index) => turn(`turn ${index}`, ASK)).join('\n'))],
    ['a clarification in the first turn', THREAD_FILE([turn('which one', CLARIFY(`${T1}, ${T2}`)), turn('second', ASK)].join('\n'))],
    ['a candidate that no earlier turn names', THREAD_FILE([turn('first', ASK), turn('which one', CLARIFY(`${T1}, ${T2}`))].join('\n'))],
    ['an unknown member of a turn', THREAD_FILE([turn('first', ASK), '      - message: "second"\n        extra: 1\n        expect: ' + ASK].join('\n'))],
    ['a clarification with one candidate', THREAD_FILE([turn('first', ASK), turn('second', ASK2), turn('which one', CLARIFY(T1))].join('\n'))],
  ])('refuses %s, naming the thread', (_name, text) => {
    expect(() => readAssistantFile(text, 3)).toThrow(UsageError);
  });

  it('refuses a candidate that only a turn outside the context window names', () => {
    const text = THREAD_FILE([turn('first', ASK), turn('second', ASK2), turn('third', ASK2), turn('fourth', ASK2), turn('which one', CLARIFY(`${T1}, ${T2}`))].join('\n'));
    expect(() => readAssistantFile(text, 3)).toThrow(/no turn of its context/);
    expect(() => readAssistantFile(text, 4)).not.toThrow();
  });
});

describe('a view turn in a thread', () => {
  const VIEW = `{ route: view, view: [${'{ entityType: thing, stableId: T-1 }'}, ${'{ entityType: thing, stableId: T-2 }'}] }`;
  const text = THREAD_FILE([turn('look at these', VIEW), turn('first', ASK), turn('which one', `{ route: clarify, intent: byId, role: id, entities: {}, candidates: [${T1}, { entityType: thing, stableId: T-2 }] }`)].join('\n'));

  it('names its elements for a later clarification, and every later turn is sent the latest view of the thread', () => {
    const file = readAssistantFile(text, 3);
    const set = { label: 'x', source: { sourceId: 'src' }, messages: [], threads: file.threads } as unknown as AssistantSet;
    const units = unitsOf([set]);
    const key = (id: string) => JSON.stringify(['node', 'src', 'thing', id]);
    expect(units.map((unit) => unit.viewKeys)).toEqual([[key('T-1'), key('T-2')], [key('T-1'), key('T-2')], [key('T-1'), key('T-2')]]);
    expect(units[1]?.earlier[0]).toMatchObject({ route: 'view', cited: [{ entityType: 'thing', stableId: 'T-1' }, { entityType: 'thing', stableId: 'T-2' }] });
  });
});

describe('the committed threads of the demo packs', READS_THE_PACKS, () => {
  it('number at least 10 for each pack, 20 in all, with 2 clarifications, each thread having a follow-up whose wording names no id', async () => {
    const sets = await loadAssistantSets(PACKS, hooks());
    for (const set of sets) expect(set.threads.length, set.label).toBeGreaterThanOrEqual(10);
    expect(sets.reduce((total, set) => total + set.threads.length, 0)).toBeGreaterThanOrEqual(20);
    const turns = sets.flatMap((set) => set.threads.flatMap((thread) => thread.turns));
    expect(turns.filter((entry) => entry.expect.route === 'clarify').length).toBeGreaterThanOrEqual(2);
    for (const set of sets) {
      for (const thread of set.threads) {
        // the thread that writes the value in its last message tests that a written value is used as typed, and has no follow-up of this kind
        if (thread.id.startsWith('a-written-')) continue;
        const followUp = thread.turns.slice(1).some((entry) => {
          // a follow-up that ends in a refusal as unplaced counts too: it is the thread with no element of the type the intent needs
          if (entry.expect.route === 'refuse') return entry.expect.cause === 'unplaced';
          if (entry.expect.route !== 'ask' && entry.expect.route !== 'clarify') return false;
          const ids = entry.expect.route === 'ask' ? Object.values(entry.expect.entities) : entry.expect.candidates.map((candidate) => candidate.stableId);
          return ids.every((id) => !entry.message.includes(id));
        });
        expect(followUp, `${set.label}/${thread.id}`).toBe(true);
      }
    }
  });

  it('hold every intent of a folder only through the messages, and every thread turn is an intent of its folder', async () => {
    const sets = await loadAssistantSets(PACKS, hooks());
    for (const set of sets) for (const thread of set.threads) for (const entry of thread.turns) if (entry.expect.route === 'ask' || entry.expect.route === 'clarify') expect(set.source.intents.map((intent) => intent.name)).toContain(entry.expect.intent);
  });
});

describe('the threads scored over a replay', READS_THE_PACKS, () => {
  const committed = () => JSON.parse(readFileSync(SCRIPTED, 'utf8')) as { note: string; folders: Record<string, string>; answers: Record<string, { reply: string }> };
  const build = async () => requestsOf(await loadAssistantSets(PACKS, hooks()), hooks());
  let built: ReturnType<typeof build> | undefined;
  const firstOf = async (name: string): Promise<string> => {
    built ??= build();
    const found = (await built).get(name);
    if (found === undefined) throw new Error(`no request ${name}`);
    return found.first;
  };
  const run = async (replay: unknown) => {
    const path = join(scratch(), 'replay.json');
    writeFileSync(path, JSON.stringify(replay));
    const out = io();
    const code = await runCli(['assistant', '--packs', PACKS, '--replay', path], out.io, hooks());
    return { code, text: out.out.join('\n'), err: out.err.join('\n') };
  };

  it('scores a follow-up that names its element by the key it was shown as the stable id the key stands for', async () => {
    const replay = committed();
    const key = await firstOf('banking-fraud/device-then-merchants#2');
    expect(key).toContain('Earlier turns of this thread');
    expect(key).toMatch(/^c1 \| "AC-0002000" \| "account"$/m);
    replay.answers[key] = { reply: JSON.stringify({ route: 'ask', intent: 'merchants-an-account-paid', entities: {}, elements: { account: 'c1' } }) };
    // in the same run, another follow-up names a key its context does not hold
    replay.answers[await firstOf('banking-fraud/address-then-show#2')] = { reply: JSON.stringify({ route: 'ask', intent: 'show-an-account', entities: {}, elements: { account: 'c9' } }) };
    const scored = await run(replay);
    expect(scored.text).not.toContain('device-then-merchants');
    expect(scored.text).toContain('miss: banking-fraud/address-then-show#2 wrong-entities');
  });

  it('shows turns 4 and 5 of a five-turn thread only the last 3 labelled turns', async () => {
    const fourth = await firstOf('banking-fraud/five-turns-the-last-one-named#5');
    for (const id of ['AC-0002071', 'AC-0002072']) expect(fourth).toContain(`"${id}"`);
    expect(fourth).not.toContain('"AC-0002070"');
  });

  it('scores a clarification right only with its intent, role, other roles and every candidate, and calls the other parts by their causes', async () => {
    const replay = committed();
    const clarify = (intent: string, over: Record<string, unknown> = {}) => ({ reply: JSON.stringify({ route: 'clarify', intent, role: 'account', entities: {}, candidates: ['c1', 'c2'], ...over }) });
    replay.answers[await firstOf('banking-fraud/two-accounts-then-which#3')] = clarify('merchants-an-account-paid');
    replay.answers[await firstOf('banking-fraud/two-accounts-who-paid#3')] = clarify('accounts-that-paid-an-account', { candidates: ['c1', 'c2', 'c3'] });
    replay.answers[await firstOf('banking-fraud/view-then-an-account#3')] = clarify('merchants-an-account-paid');
    replay.answers[await firstOf('banking-fraud/account-in-view-and-another-in-the-thread#2')] = { reply: JSON.stringify({ route: 'ask', intent: 'merchants-an-account-paid', entities: { account: 'AC-0002150' } }) };
    const scored = (await run(replay)).text;
    expect(scored).not.toContain('two-accounts-then-which');
    expect(scored).toMatch(/two-accounts-who-paid#3 (wrong-candidates|unplaced|failed)/);
    expect(scored).toContain('view-then-an-account#3 wrong-intent');
    expect(scored).toContain('account-in-view-and-another-in-the-thread#2 wrong-route');
  });

  it('is built from the labels alone: a wrong reply in an earlier turn does not change the context of the next', async () => {
    const replay = committed();
    replay.answers[await firstOf('banking-fraud/device-then-merchants#1')] = { reply: '{"route":"view"}' };
    // the next turn's request is still the committed one, so its committed reply still scores right
    const scored = (await run(replay)).text;
    expect(scored).toContain('miss: banking-fraud/device-then-merchants#1 wrong-route');
    expect(scored).not.toContain('device-then-merchants#2');
  });

  it('counts the turns with the messages in the report and holds no wording or id', async () => {
    const out = io();
    await runCli(['assistant', '--packs', PACKS, '--replay', SCRIPTED, '--json'], out.io, hooks());
    const text = out.out.join('\n');
    expect(JSON.parse(text)).toMatchObject({ refusals: { total: 30, refused: 30 }, plans: { total: 185, right: 185 } });
    for (const secret of ['AC-0002050', 'CT-00230', 'Which merchants', 'that account']) expect(text).not.toContain(secret);
  });
});

describe('the first replies of the router', READS_THE_PACKS, () => {
  const committed = () => JSON.parse(readFileSync(SCRIPTED, 'utf8')) as { note: string; folders: Record<string, string>; answers: Record<string, { reply?: string; failure?: string }> };
  const requests = async () => requestsOf(await loadAssistantSets(PACKS, hooks()), hooks());
  const json = async (replay: unknown) => {
    const path = join(scratch(), 'replay.json');
    writeFileSync(path, JSON.stringify(replay));
    const out = io();
    const code = await runCli(['assistant', '--packs', PACKS, '--replay', path, '--json'], out.io, hooks());
    return { code, result: JSON.parse(out.out.join('\n')) as { firstReplies: Record<string, unknown> }, text: out.out.join('\n') };
  };

  it('counts a request as routed from its first reply only when that reply gave its route: after other text on a line of its own too, never after a repeat or with a brace in the text', async () => {
    const replay = committed();
    const found = await requests();
    const at = (name: string) => {
      const request = found.get(name);
      if (request === undefined) throw new Error(`no request ${name}`);
      return request;
    };
    // one run over three messages, each with a right route in one reply and a wrong one in the other, so a miss names any message that took the other path
    const view = '{"route":"view"}';
    const own = at('banking-fraud/describe-the-view');
    const sameLine = at('banking-fraud/address-then-show#2');
    const brace = at('insurance-claims/address-then-phone#2');
    const committedReply = (key: string): string => {
      const answer = replay.answers[key];
      if (answer?.reply === undefined) throw new Error('no committed reply');
      return answer.reply;
    };
    const showAccount = committedReply(sameLine.first);
    const phone = committedReply(brace.first);
    replay.answers[own.first] = { reply: `It asks about the view.\n\n${view}` };
    replay.answers[own.repeat] = { reply: showAccount };
    replay.answers[sameLine.first] = { reply: `Here you go: ${view}` };
    replay.answers[sameLine.repeat] = { reply: showAccount };
    replay.answers[brace.first] = { reply: `A {brace} first.\n\n${view}` };
    replay.answers[brace.repeat] = { reply: phone };
    const { result } = await json(replay);
    expect(result).toMatchObject({ messages: 215, misses: [] });
    expect(result.firstReplies).toMatchObject({ routedOnFirst: 213, bare: 212, textAround: 2, wrongForm: 1, rescued: 2, unplaced: 0 });
    expect(result.firstReplies['ids']).toEqual([
      { name: 'banking-fraud/describe-the-view', kind: 'text-around' },
      { name: 'banking-fraud/address-then-show#2', kind: 'text-around' },
      { name: 'insurance-claims/address-then-phone#2', kind: 'wrong-form' },
    ]);
  });

  it('counts each kind on a replay with a known number of each, and the rate of the first replies that were not a bare route', async () => {
    const replay = committed();
    const found = await requests();
    const at = (name: string) => found.get(name) ?? { first: '', repeat: '' };
    const bare = (route: string) => ({ reply: JSON.stringify({ route }) });
    const a = at('banking-fraud/device-then-merchants#2');
    replay.answers[a.first] = { reply: 'Here is the route: {"route":"ask","intent":"merchants-an-account-paid","entities":{"account":"AC-0002000"}}' };
    replay.answers[a.repeat] = { reply: '{"route":"ask","intent":"merchants-an-account-paid","entities":{"account":"AC-0002000"}}' };
    const b = at('banking-fraud/address-then-show#2');
    replay.answers[b.first] = { reply: 'I would show that account.' };
    replay.answers[b.repeat] = { reply: 'Still prose.' };
    const c = at('insurance-claims/address-then-phone#2');
    replay.answers[c.first] = { reply: '{"route":"view"} and that is all.' };
    const d = at('banking-fraud/two-accounts-then-which#3');
    replay.answers[d.first] = { reply: JSON.stringify({ route: 'clarify', intent: 'merchants-an-account-paid', role: 'account', entities: {}, candidates: ['c1', 'c9'] }) };
    replay.answers[d.repeat] = { reply: JSON.stringify({ route: 'clarify', intent: 'merchants-an-account-paid', role: 'account', entities: {}, candidates: ['c1', 'c2'] }) };
    replay.answers[at('insurance-claims/filed-then-policies#2').first] = { failure: 'timeout' };
    delete replay.answers[at('insurance-claims/vehicle-then-repairer#2').first];
    const counted = await json(replay);
    expect(counted.result.firstReplies).toMatchObject({ counted: 213, bare: 209, textAround: 2, wrongForm: 1, didNotFit: 1, failed: 1, noFirstReply: 1, rescued: 2, unplaced: 1, notBare: 4 });
    expect(counted.result.firstReplies['rate']).toBeCloseTo(4 / 213, 6);
    expect(counted.result.firstReplies['ids']).toEqual(expect.arrayContaining([{ name: 'banking-fraud/device-then-merchants#2', kind: 'text-around' }, { name: 'banking-fraud/two-accounts-then-which#3', kind: 'did-not-fit' }]));
  });

  it('prints the counts and the percentage in the report, by id, and holds no reply or wording', async () => {
    const replay = committed();
    const found = await requests();
    const b = found.get('banking-fraud/address-then-show#2');
    if (b === undefined) throw new Error('no request');
    replay.answers[b.first] = { reply: 'I would show that account, AC-0002010.' };
    const path = join(scratch(), 'replay.json');
    writeFileSync(path, JSON.stringify(replay));
    const out = io();
    await runCli(['assistant', '--packs', PACKS, '--replay', path], out.io, hooks());
    const text = out.out.join('\n');
    expect(text).toContain('first replies that were not a bare route: 1 of');
    expect(text).toMatch(/\(\d+\.\d%\)/);
    expect(text).not.toContain('I would show that account');
    expect(text).not.toContain('AC-0002010');
  });

  it('counts a request with no first reply apart, never as a bare route', async () => {
    const replay = committed();
    const found = await requests();
    delete replay.answers[found.get('banking-fraud/address-then-show#2')?.first ?? ''];
    const counted = await json(replay);
    expect(counted.result.firstReplies).toMatchObject({ noFirstReply: 1, counted: 214, bare: 214 });
  });
});

describe('the committed replays of the models', READS_THE_PACKS, () => {
  const DATA = join(ROOT, 'tools', 'ask-eval', 'data', 'assistant');
  const models = readdirSync(DATA).filter((name) => name !== 'scripted' && existsSync(join(DATA, name, 'replay.json')));

  it('are the recordings of two models at least', () => {
    expect(models.length).toBeGreaterThanOrEqual(2);
  });

  it.each(models)('keep, for %s, the hash of the router text of each pack as it is now, so that no answer of the replay was recorded under another text', async (model) => {
    const replay = JSON.parse(readFileSync(join(DATA, model, 'replay.json'), 'utf8')) as { folders: Record<string, string>; answers: Record<string, unknown> };
    const given = hooks();
    for (const set of await loadAssistantSets(PACKS, given)) expect(replay.folders[set.source.sourceId]).toBe(await given.routerTextSha256(set.source));
  });

  it.each(models)('score, for %s, against their own baseline of the questions as they are now, with every request answered', async (model) => {
    const out = io();
    const code = await runCli(['assistant', '--packs', PACKS, '--replay', join(DATA, model, 'replay.json'), '--baseline', join(DATA, model, 'baseline.json')], out.io, hooks());
    expect(code, out.out.join('\n') + out.err.join('\n')).toBe(0);
    expect(out.out.join('\n')).toContain('requests with no first reply: 0');
  });
});

describe('a value the message writes', () => {
  it.each([
    ['which claims did cl-002100 file?', 'CL-002100', true],
    ['which claims went through the repairer of cl-002100?', 'CL-00210', false],
    ['claim cl-0021000 only', 'CL-002100', false],
    ['the same as (cl-002100), please', 'CL-002100', true],
    ['an id with a dot: x.y', 'x.y', true],
    ['an id with a dot: xzy', 'x.y', false],
    ['Which claims did CL-002100 file?', 'CL-002100', true],
  ])('reads %j for %s as written: %s', (wording, value, written) => {
    expect(writtenIn(wording, value)).toBe(written);
  });
});

describe('the view a turn is sent with', () => {
  const turnWithView = (wording: string, view: string, expect: string) => `      - message: "${wording}"\n        view: [${view}]\n        expect: ${expect}`;

  it('refuses a view on a view question, which carries its elements in its expectation, and an empty view', () => {
    expect(() => readAssistantFile(THREAD_FILE([turn('first', ASK), turnWithView('second', T1, VIEW)].join('\n')), 3)).toThrow(UsageError);
    expect(() => readAssistantFile(THREAD_FILE([turn('first', ASK), turnWithView('second', '', ASK2)].join('\n')), 3)).toThrow(UsageError);
  });

  it('refuses a candidate that neither a turn of the context nor the turn\'s own view holds, and takes one the own view holds', () => {
    const none = THREAD_FILE([turn('first', ASK), turnWithView('which one', '{ entityType: thing, stableId: T-3 }', CLARIFY(`${T1}, ${T2}`))].join('\n'));
    expect(() => readAssistantFile(none, 3)).toThrow(/no turn of its context/);
    const held = THREAD_FILE([turn('first', ASK), turnWithView('which one', T2, CLARIFY(`${T1}, ${T2}`))].join('\n'));
    expect(() => readAssistantFile(held, 3)).not.toThrow();
  });

  it('sends the elements with the message of that turn and every later turn, and keeps them out of the thread\'s context', () => {
    const file = readAssistantFile(THREAD_FILE([turn('first', ASK), turnWithView('second', T2, ASK2), turn('third', ASK)].join('\n')), 3);
    const set = { label: 'x', source: { sourceId: 'src' }, messages: [], threads: file.threads } as unknown as AssistantSet;
    const units = unitsOf([set]);
    const key = (id: string) => JSON.stringify(['node', 'src', 'thing', id]);
    expect(units.map((unit) => unit.viewKeys)).toEqual([[], [key('T-2')], [key('T-2')]]);
    expect(units[1]?.earlier).toEqual([{ route: 'ask', intent: 'byId', entities: { id: 'T-1' } }]);
  });

  it('writes a scripted reply that names the key of an element only the view holds, and keeps a written value as text', READS_THE_PACKS, async () => {
    const set = (await loadAssistantSets(PACKS, hooks())).find((entry) => entry.label.includes('insurance')) as AssistantSet;
    const requests = await requestsOf([set], hooks());
    const replay = JSON.parse(readFileSync(SCRIPTED, 'utf8')) as { answers: Record<string, { reply: string }> };
    const reply = (name: string) => JSON.parse(replay.answers[requests.get(name)?.first ?? '']?.reply ?? '{}') as Record<string, unknown>;
    expect(reply('insurance-claims/claim-in-view-only-then-repairer#2')).toMatchObject({ route: 'ask', entities: {}, elements: { claim: expect.stringMatching(/^c\d+$/) } });
    expect(reply('insurance-claims/a-written-claim-beside-one-in-the-thread#2')).toMatchObject({ route: 'ask', entities: { claim: 'CL-002141' } });
    expect(reply('insurance-claims/a-written-claim-beside-one-in-the-thread#2')).not.toHaveProperty('elements');
  });
});

