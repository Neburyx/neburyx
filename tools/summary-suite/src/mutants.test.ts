import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { judgeSentences } from '@neburyx-kit/grounded-answers';
import { assembleText } from '../../../ee/ask/src/case-summary/assemble.js';
import { checkedTextOf } from '../../../ee/ask/src/case-summary/judge.js';
import { describe, expect, it } from 'vitest';
import { mutatedChecks, unchangedChecks } from './mutants.js';
import { node, prop, reading } from './view.js';

const LIBRARY = realpathSync(resolve(import.meta.dirname, '../node_modules/@neburyx-kit/grounded-answers'));
const MODULES = readdirSync(join(LIBRARY, 'dist')).filter((name) => name.endsWith('.js'));
const TEXT = checkedTextOf(assembleText(reading([node('transaction', 'A', 'Item A', [prop('amount', 900, false, 'number')])])));

describe('the mutation harness on the installed check library', () => {
  it('refuses a text that no module holds, naming the mutation', async () => {
    await expect(mutatedChecks({ name: 'a text nowhere', from: 'text that is in no module of the library 7f3a', to: '' })).rejects.toThrow(/a text nowhere.*no module/u);
  });

  it('refuses a text held by more than one module, naming the mutation', async () => {
    const text = 'export function';
    expect(MODULES.filter((name) => readFileSync(join(LIBRARY, 'dist', name), 'utf8').includes(text)).length).toBeGreaterThan(1);
    await expect(mutatedChecks({ name: 'a text in many modules', from: text, to: '' })).rejects.toThrow(/a text in many modules.*more than once/u);
  });

  it('refuses a text held twice by one module, naming the mutation', async () => {
    const twice = 'assembled.unknownCountKeys.has(cite)';
    const holders = MODULES.filter((name) => readFileSync(join(LIBRARY, 'dist', name), 'utf8').split(twice).length > 2);
    expect(holders).toEqual(expect.arrayContaining(['numbers.js']));
    await expect(mutatedChecks({ name: 'a text twice in one module', from: twice, to: 'false' })).rejects.toThrow(/a text twice in one module.*more than once/u);
  });

  it('refuses a text whose two matches overlap, which a split of the module would count once', async () => {
    const overlapping = 'estimated|estimate';
    const source = readFileSync(join(LIBRARY, 'dist', 'checked-text.js'), 'utf8');
    expect(source.split(overlapping).length - 1).toBe(1);
    await expect(mutatedChecks({ name: 'an overlapping text', from: overlapping, to: 'estimated' })).rejects.toThrow(/an overlapping text.*more than once/u);
  });

  it('leaves the installed library as it was', async () => {
    const before = readFileSync(join(LIBRARY, 'dist', 'judge.js'), 'utf8');
    await mutatedChecks({ name: 'verdict wording', from: 'if (holdsVerdict(original, assembled)) {', to: 'if (false) {' });
    expect(readFileSync(join(LIBRARY, 'dist', 'judge.js'), 'utf8')).toBe(before);
  });

  it('gives, without a change, the same whole result as the installed library for sentences of each kind of check', async () => {
    const control = (await unchangedChecks())['judgeSentences'] as typeof judgeSentences;
    const keys = [...(TEXT.elementTypes?.keys() ?? [])];
    const sentences = [
      'Item A has the top amount, 900.',
      'Item A has the top amount, 901.',
      'Item A has by far the largest amount, 900.',
      'Item A is the best item and has the amount 900.',
      'Item A is listed.',
      'This does not hold for all of the transactions.',
    ].map((text) => ({ text, cites: keys }));
    const installed = judgeSentences([...sentences, { text: 'Item A is listed.', cites: [] }], TEXT);
    expect(installed.rejected.length).toBeGreaterThan(0);
    expect(installed.kept.length).toBeGreaterThan(0);
    expect(control([...sentences, { text: 'Item A is listed.', cites: [] }], TEXT)).toEqual(installed);
  });
});
