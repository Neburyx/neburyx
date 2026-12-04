import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runContractSuite } from '@neburyx-kit/contracts/testing';
import { EVAL_SCHEMAS_FOLDER, runEvalContractSuite } from '@neburyx-kit/evals/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { problemLines } from './problems.js';
import { DIRECT_PACKAGES, installedVersions, packageFolder, reportLine } from './versions.mjs';

const copies: string[] = [];
afterAll(() => {
  for (const folder of copies) rmSync(folder, { recursive: true, force: true });
});

/** A copy of a schemas folder in which the first valid fixture of the first shape that has one holds a value no schema accepts, and the name of that fixture. */
function withBrokenValidFixture(folder: string): { readonly copy: string; readonly shape: string; readonly fixture: string } {
  const copy = mkdtempSync(join(tmpdir(), 'kit-contracts-'));
  copies.push(copy);
  cpSync(folder, copy, { recursive: true });
  const shape = readdirSync(join(copy, 'fixtures')).sort().find((name) => readdirSync(join(copy, 'fixtures', name)).includes('valid'));
  const file = shape === undefined ? undefined : readdirSync(join(copy, 'fixtures', shape, 'valid')).sort()[0];
  if (shape === undefined || file === undefined) throw new Error('the folder holds no valid fixture');
  writeFileSync(join(copy, 'fixtures', shape, 'valid', file), '"a value that is not this shape"');
  return { copy, shape, fixture: file.replace(/\.json$/u, '') };
}

describe('the report of the installed packages', () => {
  it('names the six direct packages, each with the version of its installed manifest', () => {
    const versions = installedVersions();
    expect(Object.keys(versions)).toEqual(DIRECT_PACKAGES.map((name) => `@neburyx-kit/${name}`));
    for (const version of Object.values(versions)) expect(version).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(reportLine(versions).startsWith('kit contracts: ')).toBe(true);
    expect(reportLine(versions).split(', ')).toHaveLength(6);
  });
});

describe('the contract suite of the pinned contracts package', () => {
  it('finds no problem in the shipped schemas, shapes and fixtures', () => {
    expect(problemLines(runContractSuite())).toEqual([]);
  });

  it('names the shape and the fixture when a valid fixture is broken, and prints no fixture value', () => {
    const broken = withBrokenValidFixture(join(packageFolder('@neburyx-kit/contracts'), 'schemas'));
    const lines = problemLines(runContractSuite({ folder: broken.copy }));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((line) => line.includes(broken.fixture))).toBe(true);
    expect(lines.join('\n')).not.toContain('a value that is not this shape');
  });
});

describe('the contract suite of the pinned evals package', () => {
  it('finds no problem in the shipped test-set schemas, shapes and fixtures', () => {
    expect(problemLines(runEvalContractSuite())).toEqual([]);
  });

  it('names the shape and the fixture when a valid fixture is broken, and prints no fixture value', () => {
    const broken = withBrokenValidFixture(EVAL_SCHEMAS_FOLDER);
    const lines = problemLines(runEvalContractSuite({ folder: broken.copy }));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((line) => line.includes(broken.shape) && line.includes(broken.fixture))).toBe(true);
    expect(lines.join('\n')).not.toContain('a value that is not this shape');
  });
});
