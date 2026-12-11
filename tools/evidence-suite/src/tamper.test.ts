import { FINDING_CODES } from '@neburyx/ee-evidence';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { damageCases, damageProblems, findingLinesOf, otherSignerPublicKeyPem, sharedSentences } from './testing/damage.js';
import { runVerifier, type RunVerifier } from './testing/pack-tools.js';
import { el, linkRef, removeWebRoot, startSuite } from './testing/rig.js';

afterAll(removeWebRoot);

const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')], edges: [linkRef('L-1')] };

let pack: Uint8Array = new Uint8Array();
let publicKeyPem = '';
let stop = async () => {};

beforeAll(async () => {
  const suite = await startSuite({ rig: { linkMapping: { evidence: ['firstRecord'] }, links: ['L-1'], linkProps: () => ({ firstRecord: 'rec-1' }) } });
  pack = (await suite.captured(view)).bytes;
  publicKeyPem = suite.publicKeyPem;
  stop = () => suite.rig.stop();
});
afterAll(() => stop());

const seen = new Map<string, string>();

describe('a damaged pack made by the capture route', () => {
  it.each(damageCases.map((damage) => [damage.name, damage] as const))('fails verify-pack with its own finding when %s', async (_name, damage) => {
    expect(await damageProblems(runVerifier, pack, publicKeyPem, damage)).toEqual([]);
    const verdict = await runVerifier(damage.damage(pack), damage.publicKeyPem ?? publicKeyPem);
    for (const [code, sentence] of findingLinesOf(verdict.stdout)) seen.set(code, sentence);
  });

  it('is told by every finding code of the verifier at least once across the cases', () => {
    expect([...seen.keys()].sort()).toEqual([...FINDING_CODES].sort());
  });

  it('says a different thing for each finding code, but the one pair that says a file is missing', () => {
    expect(sharedSentences(seen)).toEqual([['file-missing', 'signature-missing']]);
  });

  it('finds two codes that say the same thing', () => {
    expect(sharedSentences(new Map([['a-code', '"one.txt" is lost'], ['b-code', '"two.txt" is lost'], ['c-code', 'another thing']]))).toEqual([['a-code', 'b-code']]);
    expect(sharedSentences(new Map([['a-code', 'one thing'], ['b-code', 'another thing']]))).toEqual([]);
  });

  it('holds no byte of the pack or of a key in what it says about a damage', async () => {
    const keyBody = publicKeyPem.replace(/-----[A-Z ]+-----|\s/g, '');
    for (const damage of damageCases) {
      const verdict = await runVerifier(damage.damage(pack), damage.publicKeyPem ?? publicKeyPem);
      const text = `${verdict.stdout}${verdict.stderr}`;
      expect(text).not.toContain(keyBody);
      expect(text).not.toContain(otherSignerPublicKeyPem.replace(/-----[A-Z ]+-----|\s/g, ''));
      expect(text).not.toContain('Ana Silva');
      expect(text).not.toContain('W-1');
    }
  });

  it('says of an unreadable pack that it is not a pack zip, with no path', async () => {
    for (const damage of damageCases.filter((candidate) => candidate.exit === 2)) {
      const verdict = await runVerifier(damage.damage(pack), publicKeyPem);
      expect(verdict.stderr).toBe('the pack file is not a pack zip\n');
      expect(verdict.stdout).toBe('');
    }
  });
});

describe('the tamper check', () => {
  const passesEverything: RunVerifier = () => Promise.resolve({ exit: 0, stdout: 'PASS\n', stderr: '' });

  it('reports a problem for every case when the verifier passes every pack, so each case can fail', async () => {
    for (const damage of damageCases) expect(await damageProblems(passesEverything, pack, publicKeyPem, damage), damage.name).not.toEqual([]);
  });
});
