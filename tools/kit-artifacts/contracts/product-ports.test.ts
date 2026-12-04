import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PRODUCT_PORT_FILES, runProductPorts, type PortRun } from './product-ports.mjs';

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const FILES = [{ packageDir: 'pkg', file: 'src/a.conformance.test.ts' }];

function tree(withFile: boolean): string {
  const root = mkdtempSync(join(tmpdir(), 'ports-'));
  roots.push(root);
  mkdirSync(join(root, 'pkg', 'src'), { recursive: true });
  if (withFile) writeFileSync(join(root, 'pkg', 'src', 'a.conformance.test.ts'), '');
  return root;
}

const report = (statuses: string[]): string => JSON.stringify({ testResults: [{ name: '/x/pkg/src/a.conformance.test.ts', assertionResults: statuses.map((status) => ({ status })) }] });
const run = (status: number | null, body: string): PortRun => ({ status, report: body, stderr: '' });

describe('the runner of the product port files', () => {
  it('names the three conformance files of the product, in the packages that own them', () => {
    expect(PRODUCT_PORT_FILES.map((entry) => `${entry.packageDir}/${entry.file}`)).toEqual(['ee/ai-runtime/src/text-model.conformance.test.ts', 'ee/ai-runtime/src/local-text-model.conformance.test.ts', 'ee/ask/src/model-ports.conformance.test.ts']);
  });

  it('finds no problem when the file exists, the run exits 0 and a test of the file passed', () => {
    expect(runProductPorts({ root: tree(true), files: FILES, execute: () => run(0, report(['passed', 'passed'])) })).toEqual([]);
  });

  it('fails and names the file when it is missing, without running it', () => {
    let ran = 0;
    expect(runProductPorts({ root: tree(false), files: FILES, execute: () => (ran += 1, run(0, report(['passed']))) })).toEqual(['pkg/src/a.conformance.test.ts: the file is missing']);
    expect(ran).toBe(0);
  });

  it('fails and names the file when the run exits nonzero', () => {
    expect(runProductPorts({ root: tree(true), files: FILES, execute: () => run(1, report(['passed'])) })).toEqual(['pkg/src/a.conformance.test.ts: the run exited with 1']);
  });

  it('fails and names the file when one test passed and another was skipped', () => {
    expect(runProductPorts({ root: tree(true), files: FILES, execute: () => run(0, report(['passed', 'skipped'])) })).toEqual(['pkg/src/a.conformance.test.ts: 1 tests of the file were skipped, todo or not passed']);
  });

  it.each([
    ['no test', report([])],
    ['only skipped tests', report(['skipped'])],
    ['no report', ''],
    ['a report of another file', JSON.stringify({ testResults: [{ name: '/x/pkg/src/b.test.ts', assertionResults: [{ status: 'passed' }] }] })],
  ])('fails and names the file for %s', (_name, body) => {
    expect(runProductPorts({ root: tree(true), files: FILES, execute: () => run(0, body) })).toEqual(['pkg/src/a.conformance.test.ts: no test of the file passed']);
  });
});
