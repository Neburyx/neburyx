import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCaptured, cleanDockerConfig, scratchContext, stepOf, type BuildResult } from './build.js';
import { docker } from './docker.js';

const repository = fileURLToPath(new URL('../../../../', import.meta.url));
const folders: string[] = [];
const tags: string[] = [];

afterAll(async () => {
  for (const tag of tags) await docker(['rmi', '-f', tag]);
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

describe('the Dockerfile and the lockfile', () => {
  it('hold no ssh or secret mount and no fetch of a kit package, and the kit resolution check passes on the lockfile', () => {
    const dockerfile = readFileSync(join(repository, 'deploy/docker/Dockerfile'), 'utf8');
    expect(dockerfile).not.toMatch(/--mount|--ssh|--secret|\bcurl\b|\bwget\b|\bgit clone\b/u);
    expect(dockerfile).not.toMatch(/^\s*ADD\s+(?:--\S+\s+)*(?:https?:|git@|\S+\.git\b)/mu);
    expect(dockerfile).not.toMatch(/@neburyx-kit/u);
    expect(() => execFileSync('node', ['tools/kit-artifacts/verify.mjs', '--lockfile'], { cwd: repository, stdio: 'pipe' })).not.toThrow();
  });
});

describe('a build from a clean context', () => {
  const tag = `neburyx-scratch-test:${randomBytes(4).toString('hex')}`;
  let result: BuildResult;

  beforeAll(async () => {
    const context = scratchContext(repository, []);
    const config = cleanDockerConfig();
    folders.push(context, config);
    tags.push(tag);
    result = await buildCaptured({ context, tag, dockerConfig: config });
  });

  it('exits 0 and runs the frozen install without the cache', () => {
    expect(result.code, result.log.slice(-3000)).toBe(0);
    const step = stepOf(result.log, 'pnpm install --frozen-lockfile');
    expect(step).toEqual({ found: true, cached: false, done: true });
  });

  it('names no release in the web app when no version was given, so its documentation links name main', async () => {
    expect(result.code, result.log.slice(-3000)).toBe(0);
    const page = await docker(['run', '--rm', '--entrypoint', 'cat', tag, '/app/web/index.html']);
    expect(page.code).toBe(0);
    expect(page.stdout).toContain('<div id="root">');
    expect(page.stdout).not.toContain('neburyx-release-version');
  });
});

const outdated = (mutate: (manifest: { dependencies: Record<string, string> }) => void) => (context: string): void => {
  const path = join(context, 'services/api/package.json');
  const manifest = JSON.parse(readFileSync(path, 'utf8')) as { dependencies: Record<string, string> };
  mutate(manifest);
  writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
};

describe.each([
  ['a dependency added to the manifest of an importer', outdated((manifest) => void (manifest.dependencies['is-odd'] = '3.0.1')), 'ERR_PNPM_OUTDATED_LOCKFILE'],
  ['a dependency removed from the manifest of an importer', outdated((manifest) => void delete manifest.dependencies['kysely']), 'ERR_PNPM_OUTDATED_LOCKFILE'],
  ['no vendor folder', (context: string) => rmSync(join(context, 'vendor'), { recursive: true, force: true }), 'vendor/neburyx-kit/checksums.txt: missing'],
])('a build refused for %s', (_name, mutate, diagnostic) => {
  const tag = `neburyx-refused-test:${randomBytes(4).toString('hex')}`;
  let result: BuildResult;

  beforeAll(async () => {
    const context = scratchContext(repository, []);
    const config = cleanDockerConfig();
    folders.push(context, config);
    tags.push(tag);
    mutate(context);
    result = await buildCaptured({ context, tag, dockerConfig: config });
  });

  it('fails at the install step with the diagnostic and leaves no tag', async () => {
    expect(result.code).not.toBe(0);
    expect(result.log, result.log.slice(-3000)).toContain(diagnostic);
    const step = stepOf(result.log, 'pnpm install --frozen-lockfile');
    expect(step.found).toBe(true);
    expect(step.done).toBe(false);
    expect((await docker(['image', 'inspect', tag])).code).not.toBe(0);
  });
});
