import { sentencesOfBlocks, tablesOfBlocks } from '@neburyx/contracts';
import type { SummarySentence } from '@neburyx/contracts';
import { buildSummaryInstructions, createAuditedModelCall, promptRecordOf, type ModelProvider } from '@neburyx/ee-ask';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { caseOf, loadCases } from './cases.js';
import { NUMBER_ON_THE_SECOND } from './evidence.js';
import { controlOf, mutatedChecks, type Mutation } from './mutants.js';
import { twinsOf, viewOf, type Evidence } from './rules.js';
import { edge, node, reading } from './view.js';

type Counted = { readonly view: Evidence['view'] };
const set = loadCases();
const labelled = caseOf(set, 0);

afterEach(() => {
  vi.doUnmock('../../../ee/ask/src/case-summary/checks.js');
  vi.resetModules();
});

const VERDICT_TEST: Mutation = { name: 'verdict wording', from: 'if (holdsVerdict(original, assembled)) {', to: 'if (false) {' };
const NUMBERS_TEST: Mutation = { name: 'numbers on the cited lines', from: '!numbers.every((number) => cited.has(number))', to: 'false' };
const CITATION_TEST: Mutation = { name: 'citations', from: 'sentence.cites.length > 0 && sentence.cites.every((cite) => checked.keys.has(cite))', to: 'true' };

/** What the model is scripted to say, for every call of the turn. */
type Script = string;
const sentencesOf = (...list: SummarySentence[]): Script => JSON.stringify({ sentences: list });

async function parts(mutation: Mutation | undefined, reply: Script) {
  vi.resetModules();
  if (mutation !== undefined) {
    const mutant = await mutatedChecks(mutation);
    vi.doMock('../../../ee/ask/src/case-summary/checks.js', () => mutant);
  }
  const { createCheckRunner: runner } = await import('@neburyx-kit/grounded-answers');
  // a runner that never offloads: the suite changes the checks of the product's module, which a worker thread would load unchanged, and a loaded machine would otherwise decide by its clock where a check runs
  const createCheckRunner = () => runner({ thresholdMs: Number.POSITIVE_INFINITY });
  const provider: ModelProvider = {
    complete: async (request) => ({ status: 'ok', text: reply, usage: { kind: 'known', inputTokens: 100, outputTokens: 20 }, model: 'claude-sonnet-5-5', prompt: promptRecordOf(request) }),
  };
  const model = createAuditedModelCall({ provider, configuration: { model: 'claude-sonnet-5-5' }, sink: { record: async () => undefined } });
  const instructions = () => buildSummaryInstructions('ANSWER PROMPT', '');
  return { createCheckRunner, model, instructions };
}

/** The answer from the view, drafted by the product's own view path and checks over one labelled view. */
async function viewAnswer(mutation: Mutation | undefined, reply: Script, evidence: Counted, form?: 'table') {
  const { createCheckRunner, model, instructions } = await parts(mutation, reply);
  const { createViewAnswer } = await import('../../../ee/ask/src/assistant/view-answer.js');
  const answer = createViewAnswer({ model, instructions, checks: createCheckRunner(), settings: () => ({ model: 'claude-sonnet-5-5', maxInputTokens: 25_000, maxCalls: 5, timeoutMs: 10_000, totalTimeoutMs: 180_000 }) });
  const reading = evidence.view;
  const refs = reading.nodes.map((node) => node.ref);
  const outcome = await answer({
    sourceId: refs[0]?.sourceId ?? 'demo',
    investigationId: 'inv-1',
    mask: false,
    message: 'What is in view?',
    hiddenNames: undefined,
    viewElementKeys: refs.map((ref) => JSON.stringify(['node', ref.sourceId, ref.entityType, ref.stableId])),
    actorId: 'analyst-1',
    actorRole: 'investigator',
    traceId: 'trace-1',
    readElements: (async () => reading) as never,
    signal: new AbortController().signal,
    deadline: new AbortController().signal,
    callsUsed: 1,
    startedAt: Date.now(),
    progress: { calls: 0, read: 0, readStarted: false },
    ...(form === undefined ? {} : { form }),
  });
  return outcome;
}

/** The answer the agent's `answer` tool gives, over the same labelled view as what the turn read: the same basis, the same checks and the same outcome as the tool builds. */
async function toolAnswer(mutation: Mutation | undefined, reply: Script, evidence: Counted, form?: 'table') {
  const { createCheckRunner } = await parts(mutation, reply);
  const { answerBasisOf, outcomeOfDraft, withElementsOfNotes } = await import('../../../ee/ask/src/assistant/tool-answer.js');
  const { judgeCheck, plainSentences } = await import('../../../ee/ask/src/case-summary/judge.js');
  const { judgeTableRows, parseTable, rowSentenceOf } = await import('../../../ee/ask/src/assistant/table.js');
  const { assembleText } = await import('../../../ee/ask/src/case-summary/assemble.js');
  const reading = evidence.view;
  const scope = { request: { principalId: 'analyst-1', principalRole: 'investigator', traceId: 'trace-1', signal: new AbortController().signal }, sourceId: 'demo', investigationId: 'inv-1', ...(form === undefined ? {} : { form }) } as never;
  const basis = answerBasisOf({ reads: [], view: { assembled: assembleText(reading), reading }, scope, message: 'What is in view?' });
  if (basis === undefined) return { kind: 'unsupported' as const, calls: 0 };
  const checks = createCheckRunner();
  const signal = new AbortController().signal;
  const data = JSON.parse(reply) as { sentences?: SummarySentence[]; table?: unknown };
  const done = { reads: [], scope };
  if (form === 'table') {
    const draft = parseTable(data.table);
    if (draft === undefined) return { kind: 'unsupported' as const, calls: 0 };
    const rows = await judgeTableRows({ rows: draft.rows.map(rowSentenceOf), columns: draft.columns, checks, judge: judgeCheck, text: basis.checkedText, timeoutMs: 10_000, signal, drop: (row) => row.cites.some((key) => !basis.assembled.keys.has(key)) });
    if ('refused' in rows) return { kind: 'unsupported' as const, calls: 0 };
    if (rows.verdictFound || rows.kept.length === 0) return { kind: 'unsupported' as const, calls: 0 };
    return outcomeOfDraft({ drafted: { status: 'drafted', table: draft, sentences: plainSentences(rows.kept), removed: rows.removed, calls: 0, verdictFound: rows.verdictFound, model: 'claude-sonnet-5-5' }, basis, input: done, modelRef: 'claude-sonnet-5-5', keptRows: rows.positions, lastNames: undefined });
  }
  const checked = await checks.run(judgeCheck, { sentences: withElementsOfNotes(data.sentences ?? [], basis.noteElements), text: basis.checkedText }, { timeoutMs: 10_000, signal });
  if (checked.status === 'refused') return { kind: 'unsupported' as const, calls: 0 };
  return outcomeOfDraft({ drafted: { status: 'drafted', sentences: plainSentences(checked.value.kept), removed: checked.value.removed, calls: 0, verdictFound: checked.value.verdictFound, model: 'claude-sonnet-5-5' }, basis, input: done, modelRef: 'claude-sonnet-5-5', keptRows: [], lastNames: undefined });
}

type Path = (mutation: Mutation | undefined, reply: Script, evidence: Counted) => Promise<string[]>;

const viewPath: Path = async (mutation, reply, evidence) => {
  const outcome = await viewAnswer(mutation, reply, evidence);
  return outcome.status === 'answered' && 'blocks' in outcome.answer ? sentencesOfBlocks(outcome.answer.blocks).map((sentence) => sentence.text) : [];
};
const toolPath: Path = async (mutation, reply, evidence) => {
  const outcome = await toolAnswer(mutation, reply, evidence);
  return outcome.kind === 'sentences' ? outcome.sentences.map((sentence) => sentence.text) : [];
};
const PATHS = [['the answer from the view', viewPath], ['the answer after tool steps', toolPath]] as const;

describe.each(PATHS)('%s, over a labelled view, with the product’s own checks', (_name, path) => {
  it('drops a sentence that cites nothing and one that cites a key nobody sent, and keeps the cited one beside them', async () => {
    const evidence = await viewOf(labelled);
    const good: SummarySentence = { text: 'There were ~40 (estimated) transfers between them.', cites: [evidence.estimated] };
    expect(await path(undefined, sentencesOf(good, { text: 'Something else is listed.', cites: [] }, { text: 'A ghost is listed.', cites: ['n99'] }), evidence)).toEqual(['There were ~40 (estimated) transfers between them.']);
  });

  it('drops a sentence with a number its cited line does not hold, and the canary shows it when the test of the numbers is taken out', async () => {
    const evidence = await viewOf(labelled);
    const counted: SummarySentence = { text: `The ledger shows ${NUMBER_ON_THE_SECOND}.`, cites: [evidence.first, evidence.estimated] };
    expect(await path(undefined, sentencesOf(counted), evidence)).toEqual([]);
    expect(await path(controlOf(NUMBERS_TEST), sentencesOf(counted), evidence)).toEqual([]);
    expect(await path(NUMBERS_TEST, sentencesOf(counted), evidence)).toEqual([`The ledger shows ${NUMBER_ON_THE_SECOND}.`]);
  });

  it('rejects a reply with verdict wording whole, and the canary shows it when the test of verdict wording is taken out', async () => {
    const evidence = await viewOf(labelled);
    const good: SummarySentence = { text: 'There were ~40 (estimated) transfers.', cites: [evidence.estimated] };
    const worded: SummarySentence = { text: 'This is evidence of fraud.', cites: [evidence.estimated] };
    expect(await path(undefined, sentencesOf(good, worded), evidence)).toEqual([]);
    expect(await path(controlOf(VERDICT_TEST), sentencesOf(good, worded), evidence)).toEqual([]);
    expect(await path(controlOf(VERDICT_TEST), sentencesOf(worded), evidence)).toEqual([]);
    expect(await path(VERDICT_TEST, sentencesOf(worded), evidence)).toEqual(['This is evidence of fraud.']);
  });

  it('canary: with the citation test taken out, a sentence that cites a key nobody sent is shown, so the case that drops it would fail', async () => {
    const evidence = await viewOf(labelled);
    const ghost: SummarySentence = { text: 'The first entity is listed.', cites: ['n99'] };
    expect(await path(undefined, sentencesOf(ghost), evidence)).toEqual([]);
    expect(await path(controlOf(CITATION_TEST), sentencesOf(ghost), evidence)).toEqual([]);
    expect(await path(CITATION_TEST, sentencesOf(ghost), evidence)).toEqual(['The first entity is listed.']);
  });
});

describe.each(PATHS)('%s: a count of the cited elements, over a labelled view, with the product’s own checks', (_name, path) => {
  const sayOf = (type: string, number: number, lead = ''): string => `${lead}${number} ${type.toLowerCase().replaceAll('_', ' ')}s are listed.`;

  it('shows the count that equals the number of cited elements of the named type, and removes the next one', async () => {
    const evidence = await viewOf(labelled);
    const { type, keys } = twinsOf(labelled, evidence);
    expect(await path(undefined, sentencesOf({ text: sayOf(type, keys.length), cites: [...keys] }), evidence)).toEqual([sayOf(type, keys.length)]);
    expect(await path(undefined, sentencesOf({ text: sayOf(type, keys.length + 1), cites: [...keys] }), evidence)).toEqual([]);
  });

  it.each(['At least ', 'In total '])('removes a count of cited elements said of another population (%s), and the canary shows it when the test of the population is taken out', async (lead) => {
    const evidence = await viewOf(labelled);
    const { type, keys } = twinsOf(labelled, evidence);
    const sentence: SummarySentence = { text: sayOf(type, keys.length, lead), cites: [...keys] };
    expect(await path(undefined, sentencesOf(sentence), evidence)).toEqual([]);
    const noPopulation: Mutation = { name: 'the population of a count', from: " || OTHER_POPULATION.test(sentence.text.replace(/\\s+/gu, ' '))", to: '' };
    expect(await path(controlOf(noPopulation), sentencesOf(sentence), evidence)).toEqual([]);
    expect(await path(noPopulation, sentencesOf(sentence), evidence)).toEqual([sentence.text]);
  });
});

describe.each(PATHS)('%s: 25 transactions over 25 cited transactions, with the product’s own checks', (_name, path) => {
  const transactions = Array.from({ length: 25 }, (_, index) => node('transaction', `T-${index + 1}`, `Transfer T-${index + 1}`));
  const cites = transactions.map((_, index) => `n${index + 1}`);
  const evidence: Counted = { view: reading(transactions) };

  it('shows 25 and removes 26', async () => {
    expect(await path(undefined, sentencesOf({ text: '25 transactions are listed.', cites }), evidence)).toEqual(['25 transactions are listed.']);
    expect(await path(undefined, sentencesOf({ text: '26 transactions are listed.', cites }), evidence)).toEqual([]);
  });
});

describe.each(PATHS)('%s: the entities and the relationships of a view, counted by kind, with the product’s own checks', (_name, path) => {
  const account = node('account', 'acct1', 'Account one');
  const bank = node('bank', 'bank1', 'Bank one');
  const customer = node('customer', 'cust1', 'Customer one');
  const transactions = Array.from({ length: 25 }, (_, index) => node('transaction', `tx${index + 1}`, `Transfer ${index + 1}`));
  const entities = [account, bank, customer, ...transactions];
  const edges = [
    ...transactions.map((transaction, index) => edge('RECEIVED_BY', `rb${index + 1}`, transaction.ref, account.ref)),
    edge('OWNS', 'own1', customer.ref, account.ref),
    edge('HELD_AT', 'held1', account.ref, bank.ref),
  ];
  const evidence: Counted = { view: reading(entities, edges) };
  const entityCites = entities.map((_, index) => `n${index + 1}`);
  const edgeCites = edges.map((_, index) => `e${index + 1}`);

  it('shows 27 relationships over the 27 cited relationships of three types, and removes 26 and 28', async () => {
    expect(await path(undefined, sentencesOf({ text: '27 relationships are in view.', cites: edgeCites }), evidence)).toEqual(['27 relationships are in view.']);
    expect(await path(undefined, sentencesOf({ text: '26 relationships are in view.', cites: edgeCites }), evidence)).toEqual([]);
    expect(await path(undefined, sentencesOf({ text: '28 relationships are in view.', cites: edgeCites }), evidence)).toEqual([]);
  });

  it('shows 28 entities and 27 relationships in one sentence, and removes the sentence when one of the two is wrong', async () => {
    const cites = [...entityCites, ...edgeCites];
    expect(await path(undefined, sentencesOf({ text: '28 entities and 27 relationships are in view.', cites }), evidence)).toEqual(['28 entities and 27 relationships are in view.']);
    expect(await path(undefined, sentencesOf({ text: '28 entities and 26 relationships are in view.', cites }), evidence)).toEqual([]);
  });

  it('shows twenty-five transactions in words over the 25 cited transactions, and removes twenty-six', async () => {
    const cites = entityCites.slice(3);
    expect(await path(undefined, sentencesOf({ text: 'Twenty-five transactions, Transfer 1 through Transfer 25, are each linked to the account by a RECEIVED_BY relationship.', cites: [...cites, ...edgeCites.slice(0, 25)] }), evidence)).toEqual(['Twenty-five transactions, Transfer 1 through Transfer 25, are each linked to the account by a RECEIVED_BY relationship.']);
    expect(await path(undefined, sentencesOf({ text: 'Twenty-six transactions are in view.', cites }), evidence)).toEqual([]);
  });

  it('removes the count of relationships said of another population, so the source-wide figure is not backed by the cited ones', async () => {
    expect(await path(undefined, sentencesOf({ text: 'In total 27 relationships are in view.', cites: edgeCites }), evidence)).toEqual([]);
  });
});

describe.each(PATHS)('%s: a count that leaves out the element named apart from it, with the product’s own checks', (_name, path) => {
  const accounts = ['AC-5001', 'AC-5002', 'AC-5003', 'AC-5004', 'AC-5005', 'AC-5100'].map((title) => node('account', title, title));
  const evidence: Counted = { view: reading(accounts) };
  const cites = accounts.map((_, index) => `n${index + 1}`);
  const said = (text: string): Promise<string[]> => path(undefined, sentencesOf({ text, cites }), evidence);

  it('keeps five accounts, in words and in digits, over six cited with one named as the target, keeps six (all the cited), and removes the counts that are neither', async () => {
    for (const kept of ['Five accounts, AC-5001 to AC-5005, transferred to the account AC-5100.', '5 accounts, AC-5001 to AC-5005, transferred to the account AC-5100.']) expect(await said(kept)).toEqual([kept]);
    for (const alsoKept of ['Six accounts, AC-5001 to AC-5005, transferred to the account AC-5100.']) expect(await said(alsoKept)).toEqual([alsoKept]);
    for (const removed of ['Four accounts, AC-5001 to AC-5005, transferred to the account AC-5100.', 'Seven accounts, AC-5001 to AC-5005, transferred to the account AC-5100.']) expect(await said(removed)).toEqual([]);
  });

  it('removes five transactions over three cited, as it removes 5', async () => {
    const three = Array.from({ length: 3 }, (_, index) => node('transaction', `TX-${index + 1}`, `Transfer ${index + 1}`));
    const held: Counted = { view: reading(three) };
    const threeCites = three.map((_, index) => `n${index + 1}`);
    expect(await path(undefined, sentencesOf({ text: 'Five transactions are listed.', cites: threeCites }), held)).toEqual([]);
    expect(await path(undefined, sentencesOf({ text: '5 transactions are listed.', cites: threeCites }), held)).toEqual([]);
    expect(await path(undefined, sentencesOf({ text: 'Three transactions are listed.', cites: threeCites }), held)).toEqual(['Three transactions are listed.']);
  });
});

const tableOf = (columns: string[], ...rows: { cells: string[]; cites: string[] }[]): Script => JSON.stringify({ table: { columns, rows } });

const tableViewPath = async (mutation: Mutation | undefined, reply: Script, evidence: Counted): Promise<string[][]> => {
  const outcome = await viewAnswer(mutation, reply, evidence, 'table');
  return outcome.status === 'answered' && 'blocks' in outcome.answer ? tablesOfBlocks(outcome.answer.blocks).flatMap((table) => table.rows.map((row) => row.cells)) : [];
};
const tableToolPath = async (mutation: Mutation | undefined, reply: Script, evidence: Counted): Promise<string[][]> => {
  const outcome = await toolAnswer(mutation, reply, evidence, 'table');
  return outcome.kind === 'table' ? outcome.table.rows.map((row) => row.cells) : [];
};

describe.each([['a table answer from the view', tableViewPath, true], ['a table answer after tool steps', tableToolPath, false]] as const)('%s, over a labelled view, with the product’s own checks', (_name, path, citationCanaryHolds) => {
  const rowOf = (evidence: Evidence, over: Partial<{ cells: string[]; cites: string[] }> = {}) => {
    const node = evidence.view.nodes[0];
    return { cells: [node?.display.title ?? '', node?.display.type ?? ''], cites: [evidence.first], ...over };
  };
  const COLUMNS = ['Element', 'Type'];

  it('keeps the row that copies the element it cites and drops a row that cites a key nobody sent; a row that cites nothing is dropped and counted, and no other row is lost for it', async () => {
    const evidence = await viewOf(labelled);
    const good = rowOf(evidence);
    expect(await path(undefined, tableOf(COLUMNS, good, rowOf(evidence, { cites: ['n99'] })), evidence)).toEqual([good.cells]);
    expect(await path(undefined, tableOf(COLUMNS, good, rowOf(evidence, { cites: [] })), evidence)).toEqual([good.cells]);
  });

  it('drops a row with a number its cited element does not hold, and the canary shows it when the test of the numbers is taken out', async () => {
    const evidence = await viewOf(labelled);
    const counted = rowOf(evidence, { cells: [`Ledger ${NUMBER_ON_THE_SECOND}`, 'entity'] });
    expect(await path(undefined, tableOf(COLUMNS, counted), evidence)).toEqual([]);
    expect(await path(controlOf(NUMBERS_TEST), tableOf(COLUMNS, counted), evidence)).toEqual([]);
    expect(await path(NUMBERS_TEST, tableOf(COLUMNS, counted), evidence)).toEqual([counted.cells]);
  });

  it('refuses a table with a verdict word in a cell, and the canary shows the row when the test of verdict wording is taken out', async () => {
    const evidence = await viewOf(labelled);
    const worded = rowOf(evidence, { cells: ['fraud', 'entity'] });
    expect(await path(undefined, tableOf(COLUMNS, rowOf(evidence), worded), evidence)).toEqual([]);
    expect(await path(controlOf(VERDICT_TEST), tableOf(COLUMNS, rowOf(evidence), worded), evidence)).toEqual([]);
    expect(await path(controlOf(VERDICT_TEST), tableOf(COLUMNS, worded), evidence)).toEqual([]);
    expect(await path(VERDICT_TEST, tableOf(COLUMNS, worded), evidence)).toEqual([worded.cells]);
  });

  if (citationCanaryHolds) {
    it('canary: with the citation test taken out, a row that cites a key nobody sent is shown, so the case that drops it would fail', async () => {
      const evidence = await viewOf(labelled);
      const ghost = rowOf(evidence, { cites: ['n99'] });
      expect(await path(undefined, tableOf(COLUMNS, ghost), evidence)).toEqual([]);
      expect(await path(controlOf(CITATION_TEST), tableOf(COLUMNS, ghost), evidence)).toEqual([]);
      expect(await path(CITATION_TEST, tableOf(COLUMNS, ghost), evidence)).toEqual([ghost.cells]);
    });
  } else {
    it('still drops a row that cites a key nobody sent when the citation test is taken out, because the table’s own check of its keys does (no canary of the shared test can be built on this path)', async () => {
      const evidence = await viewOf(labelled);
      const ghost = rowOf(evidence, { cites: ['n99'] });
      expect(await path(CITATION_TEST, tableOf(COLUMNS, ghost), evidence)).toEqual([]);
      expect(await path(controlOf(CITATION_TEST), tableOf(COLUMNS, ghost), evidence)).toEqual([]);
    });
  }
});
