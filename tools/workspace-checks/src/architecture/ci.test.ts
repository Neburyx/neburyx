import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { repoRoot } from '../workspace.js';

const scripts = z.object({ scripts: z.record(z.string(), z.string()) });
const workflow = z.object({ jobs: z.record(z.string(), z.object({ strategy: z.object({ matrix: z.record(z.string(), z.array(z.string())) }).optional(), steps: z.array(z.object({ run: z.string().optional() })) })) });

function scriptsOf(...path: string[]): Record<string, string> {
  return scripts.parse(JSON.parse(readFileSync(join(repoRoot, ...path, 'package.json'), 'utf8'))).scripts;
}

describe('the workspace checks in CI', () => {
  it('are run by the unit job, in its rest group: the last step runs the root script of the group, and that script leaves out only the web client and the API', () => {
    const ci = workflow.parse(parse(readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8')));
    expect(ci.jobs['unit']?.steps.at(-1)?.run).toBe('pnpm test:unit:${{ matrix.group }}');
    expect(ci.jobs['unit']?.strategy?.matrix?.['group']).toContain('rest');
    expect(scriptsOf()['test:unit:rest']).toContain('--filter "!@neburyx/web" --filter "!@neburyx/api" --filter "!neburyx"');
  });

  it('are reached by the root test script, which runs every workspace package', () => {
    expect(scriptsOf()['test']).toContain('pnpm -r test');
  });

  it('are in the package whose test script runs all its tests', () => {
    expect(scriptsOf('tools', 'workspace-checks')['test']).toBe('vitest run');
  });

  it('include the check for domain words in the repository, a test of the package that runs them', () => {
    expect(existsSync(join(repoRoot, 'tools', 'workspace-checks', 'src', 'domain-words', 'repo.test.ts'))).toBe(true);
    expect(readFileSync(join(repoRoot, 'tools', 'workspace-checks', 'vitest.config.ts'), 'utf8')).toContain("exclude: [...configDefaults.exclude, 'fixtures/**']");
  });
});
