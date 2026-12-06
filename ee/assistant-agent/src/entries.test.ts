import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as main from './index.js';
import * as testing from './testing.js';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { readonly exports: Readonly<Record<string, { readonly types: string; readonly default: string }>> };

describe('the entries of the package', () => {
  it('keeps the runner made for tests off the main entry', () => {
    expect(Object.keys(main)).not.toContain('analysisRunnerForTest');
    expect(Object.keys(main)).toContain('analysisRunnerFor');
  });

  it('gives the runner made for tests through the testing entry alone, which holds only test helpers', () => {
    expect(Object.keys(testing)).toEqual(['analysisRunnerForTest']);
    expect(Object.keys(manifest.exports).sort()).toEqual(['.', './testing']);
    expect(manifest.exports['./testing']).toEqual({ types: './dist/testing.d.ts', default: './dist/testing.js' });
  });
});
