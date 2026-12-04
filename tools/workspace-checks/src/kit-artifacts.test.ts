import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import { repoRoot } from './workspace.js';

const step = z.object({ uses: z.string().optional(), run: z.string().optional(), with: z.record(z.string(), z.unknown()).optional() });
const workflow = z.object({ jobs: z.record(z.string(), z.object({ steps: z.array(step) })) }).parse(parse(readFileSync(join(repoRoot, '.github', 'workflows', 'ci.yml'), 'utf8')));
const stepNames = (job: string): (string | undefined)[] => (workflow.jobs[job]?.steps ?? []).map((entry) => entry.uses?.split('@')[0] ?? entry.run);

describe('the checks of the vendored libraries in CI', () => {
  it('runs the checksum check in its own job, before any install and with no way to skip it', () => {
    expect(stepNames('kit-artifacts')).toEqual(['actions/checkout', 'actions/setup-node', 'node tools/kit-artifacts/verify.mjs --lockfile']);
    const runs = Object.values(workflow.jobs).flatMap((job) => job.steps.flatMap((entry) => entry.run ?? []));
    expect(runs.filter((run) => run.includes('--ignore-scripts'))).toEqual([]);
  });

  it('runs the licence-and-notices check in its own job, after a frozen install', () => {
    expect(stepNames('licences')).toEqual(['actions/checkout', 'actions/setup-node', 'corepack enable', 'pnpm install --frozen-lockfile', 'pnpm check:kit-licences']);
  });
});

describe('the image build context', () => {
  const dockerignore = readFileSync(join(repoRoot, '.dockerignore'), 'utf8').split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('!'));
  const dockerfile = readFileSync(join(repoRoot, 'deploy', 'docker', 'Dockerfile'), 'utf8').split('\n');
  const matches = (pattern: string, path: string): boolean => {
    const source = pattern.replace(/\/$/, '').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '\u0000').replace(/\*/g, '[^/]*').replace(/\u0000/g, '(?:.*/)?');
    return new RegExp(`^${source}(?:/.*)?$`).test(path);
  };

  const vendored = readFileSync(join(repoRoot, 'vendor', 'neburyx-kit', 'checksums.txt'), 'utf8')
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => `vendor/neburyx-kit/${line.split(/\s+/u)[1] ?? ''}`);

  it('reads the tarball paths from the vendored metadata', () => {
    expect(vendored.length).toBeGreaterThan(0);
    for (const path of vendored) expect(path).toMatch(/\.tgz$/u);
  });

  it.each(['vendor', 'vendor/neburyx-kit/checksums.txt', ...vendored, 'tools/kit-artifacts/verify.mjs', 'tools/kit-artifacts/tarball.mjs', 'tools/kit-artifacts/package.json', 'pnpm-workspace.yaml'])('does not leave %s out of the context', (path) => {
    expect(dockerignore.filter((pattern) => matches(pattern, path))).toEqual([]);
  });

  it('copies the whole context before the frozen install, so the install script finds the vendored files', () => {
    const copy = dockerfile.findIndex((line) => line === 'COPY . .');
    const install = dockerfile.findIndex((line) => line === 'RUN pnpm install --frozen-lockfile');
    expect(copy).toBeGreaterThanOrEqual(0);
    expect(install).toBeGreaterThan(copy);
  });

  it('plants an ignored pattern that the matcher catches', () => {
    expect(matches('vendor', 'vendor/neburyx-kit/checksums.txt')).toBe(true);
    expect(matches('**/*.tgz', 'vendor/neburyx-kit/x.tgz')).toBe(true);
    expect(matches('**/node_modules', 'vendor/neburyx-kit/checksums.txt')).toBe(false);
  });
});
