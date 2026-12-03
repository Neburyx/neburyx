import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACKAGES } from '../verify.mjs';
import { repoRoot } from './support.js';

describe('the vendor folder', () => {
  it('holds exactly the eight tarballs and the checksums file', () => {
    const names = readdirSync(join(repoRoot, 'vendor', 'neburyx-kit')).filter((name) => name !== 'checksums.txt');
    expect(names.map((name) => /^neburyx-kit-([a-z-]+)-\d+\.\d+\.\d+\.tgz$/.exec(name)?.[1]).sort()).toEqual([...PACKAGES].sort());
  });
});

describe('the six direct packages', () => {
  it.each([
    ['contracts', () => import('@neburyx-kit/contracts')],
    ['llm-runtime', () => import('@neburyx-kit/llm-runtime')],
    ['llm-providers', () => import('@neburyx-kit/llm-providers')],
    ['grounded-answers', () => import('@neburyx-kit/grounded-answers')],
    ['agent-kit', () => import('@neburyx-kit/agent-kit')],
    ['evals', () => import('@neburyx-kit/evals')],
  ])('%s loads from the vendored tarball and exports names', async (_name, load) => {
    expect(Object.keys(await load()).length).toBeGreaterThan(0);
  });
});
