import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { assistantQuestionsSetHash } from './assistant-questions.js';
import { loadAssistantSets } from './assistant-run.js';
import { questionsSetHash } from './baseline.js';
import { runCli } from './cli.js';
import { loadSets } from './sets.js';
import { cleanUp, hooksWith, io, scratch } from './testing/hooks.js';

afterAll(cleanUp);

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const PACKS = join(ROOT, 'domain-packs');
const DATA = join(ROOT, 'tools', 'ask-eval', 'data');
const hooks = () => hooksWith(() => ({ failure: 'timeout' }));

/** Taken from the hash functions as they were before the library's `setHash` took over, over these committed sets. */
const ASK_HASH = '5eaa26d595330e2236691432d2fe071668dfb6526a09de38b5b231f554b2b90b';
const ROUTER_HASH = 'c04d7e362b0028907b6bf48b512f34b0e7aeb3379d4070d0fba943b347ae3606';
const EMPTY_HASH = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const READS_THE_PACKS = { timeout: 30_000 };

const baselineOf = (path: string): { replay: { questions: string } } => JSON.parse(readFileSync(path, 'utf8')) as { replay: { questions: string } };

describe('the hashes of the committed question sets', READS_THE_PACKS, () => {
  it('are the ones the committed baselines were made for', async () => {
    const ask = await loadSets({ packs: PACKS }, hooks());
    expect(questionsSetHash(ask)).toBe(ASK_HASH);
    expect(assistantQuestionsSetHash(await loadAssistantSets(PACKS, hooks()))).toBe(ROUTER_HASH);
    expect(baselineOf(join(DATA, 'baseline.json')).replay.questions).toBe(ASK_HASH);
    expect(baselineOf(join(DATA, 'assistant', 'claude-haiku-5-5', 'baseline.json')).replay.questions).toBe(ROUTER_HASH);
    expect(baselineOf(join(DATA, 'assistant', 'claude-sonnet-5-5', 'baseline.json')).replay.questions).toBe(ROUTER_HASH);
  });

  it('are the same under the order of the questions, and differ when a wording, an id or an expectation changes', async () => {
    const [first, ...rest] = await loadSets({ packs: PACKS }, hooks());
    if (first === undefined || first.questions[0] === undefined) throw new Error('no set');
    const [head, ...tail] = first.questions;
    if (head === undefined) throw new Error('no question');
    const with_ = (changed: typeof head) => [{ ...first, questions: [changed, ...tail] }, ...rest];
    expect(questionsSetHash([{ ...first, questions: [...first.questions].reverse() }, ...rest])).toBe(ASK_HASH);
    expect(questionsSetHash(with_({ ...head, wording: `${head.wording}!` }))).not.toBe(ASK_HASH);
    expect(questionsSetHash(with_({ ...head, id: `${head.id}-x` }))).not.toBe(ASK_HASH);
    expect(questionsSetHash(with_({ ...head, expect: head.expect === 'refuse' ? { intent: 'x', entities: {} } : 'refuse' }))).not.toBe(ASK_HASH);
  });

  it('are the hash of nothing for an empty set', () => {
    expect(questionsSetHash([])).toBe(EMPTY_HASH);
    expect(assistantQuestionsSetHash([])).toBe(EMPTY_HASH);
  });

  it('refuse a baseline made for other questions, with the existing message', async () => {
    const path = join(scratch(), 'baseline.json');
    writeFileSync(path, JSON.stringify({ replay: { ...baselineOf(join(DATA, 'baseline.json')).replay, questions: 'f'.repeat(64) } }));
    const run = io();
    expect(await runCli(['--packs', PACKS, '--replay', join(DATA, 'replay.json'), '--baseline', path], run.io, hooks())).toBe(2);
    expect(run.err.join('\n')).toContain('the baseline was made for other questions');
  });

  it('are printed by the report as before', async () => {
    const run = io();
    await runCli(['--packs', PACKS, '--replay', join(DATA, 'replay.json'), '--json'], run.io, hooks());
    expect((JSON.parse(run.out.join('\n')) as { questions: string }).questions).toBe(ASK_HASH);
  });
});
