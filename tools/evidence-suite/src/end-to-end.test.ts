import { PACK_NOTICE } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { endToEndProblems, filesOf, runVerifier, textOf, type RunVerifier } from './testing/pack-tools.js';
import { el, removeWebRoot, startSuite } from './testing/rig.js';

afterAll(removeWebRoot);

const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')] };

describe('a pack made by the capture route', () => {
  it('passes verify-pack with the public key and carries the pack hash of the answer', async () => {
    const suite = await startSuite();
    const { created, bytes } = await suite.captured(view);
    const verdict = await runVerifier(bytes, suite.publicKeyPem);
    expect(verdict.exit).toBe(0);
    expect(verdict.stdout).toContain(created.sha256);
    expect(await endToEndProblems(runVerifier, bytes, suite.publicKeyPem, created.sha256)).toEqual([]);
    await suite.rig.stop();
  });

  it('holds the six files of a pack, lists every file but the sums and the signature in SHA256SUMS and states that it is not a legal archive', async () => {
    const suite = await startSuite();
    const { bytes } = await suite.captured(view);
    const names = filesOf(bytes).map((file) => file.name).sort();
    expect(names).toEqual(['SHA256SUMS', 'SHA256SUMS.sig', 'elements.jsonl', 'evidence.jsonl', 'manifest.json', 'queries.jsonl']);
    const listed = textOf(bytes, 'SHA256SUMS').trim().split('\n').map((line) => line.split(/\s+/).at(-1));
    expect(listed.sort()).toEqual(['elements.jsonl', 'evidence.jsonl', 'manifest.json', 'queries.jsonl']);
    expect((JSON.parse(textOf(bytes, 'manifest.json')) as { notice: string }).notice).toBe(PACK_NOTICE);
    await suite.rig.stop();
  });

  it('differs between two captures of one view only in the fields the format names', async () => {
    const suite = await startSuite();
    const first = await suite.captured(view);
    const second = await suite.captured(view, first.investigation);
    for (const name of ['elements.jsonl', 'evidence.jsonl']) expect(textOf(second.bytes, name)).toBe(textOf(first.bytes, name));
    const stripped = (bytes: Uint8Array) => {
      const manifest = JSON.parse(textOf(bytes, 'manifest.json')) as Record<string, unknown> & { sourceReadContext: Record<string, unknown> };
      const { packId, capturedAtUtc, captureWindow, sourceReadContext, ...rest } = manifest;
      const { bookmarks, ...context } = sourceReadContext;
      void [packId, capturedAtUtc, captureWindow, bookmarks];
      const queries = textOf(bytes, 'queries.jsonl').trim().split('\n').map((line) => {
        const { completedAt, ...query } = JSON.parse(line) as Record<string, unknown>;
        void completedAt;
        return query;
      });
      return { rest, context, queries };
    };
    expect(stripped(second.bytes)).toEqual(stripped(first.bytes));
    expect((await runVerifier(first.bytes, suite.publicKeyPem)).exit).toBe(0);
    expect((await runVerifier(second.bytes, suite.publicKeyPem)).exit).toBe(0);
    await suite.rig.stop();
  });
});

describe('the end-to-end check', () => {
  it('reports a problem for a verifier that passes every pack, so the check can fail', async () => {
    const suite = await startSuite();
    const { created, bytes } = await suite.captured(view);
    const passesEverything: RunVerifier = () => Promise.resolve({ exit: 0, stdout: `PASS\npack hash: ${created.sha256}\n`, stderr: '' });
    const problems = await endToEndProblems(passesEverything, bytes, suite.publicKeyPem, created.sha256);
    expect(problems).toEqual(['a changed file does not exit 1', 'a changed file is reported as passed']);
    await suite.rig.stop();
  });
});
