import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildCaptured, cleanDockerConfig, scratchContext, stepOf, type BuildResult } from './build.js';
import { docker } from './docker.js';

const repository = fileURLToPath(new URL('../../../../', import.meta.url));
const NEW_FILES = ['services/api/src/image/library-smoke.mjs'];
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
    expect(dockerfile).not.toMatch(/@neburyx-kit/u);
    expect(() => execFileSync('node', ['tools/kit-artifacts/verify.mjs', '--lockfile'], { cwd: repository, stdio: 'pipe' })).not.toThrow();
  });
});

describe('a build from a clean context', () => {
  const tag = `neburyx-scratch-test:${randomBytes(4).toString('hex')}`;
  let result: BuildResult;

  beforeAll(async () => {
    const context = scratchContext(repository, NEW_FILES);
    const config = cleanDockerConfig();
    const logs = scratchContext(repository, []);
    folders.push(context, config, logs);
    tags.push(tag);
    result = await buildCaptured({ context, tag, dockerConfig: config, logFile: join(logs, 'build.log') });
  });

  it('exits 0 and runs the frozen install without the cache', () => {
    expect(result.code).toBe(0);
    const step = stepOf(result.log, 'pnpm install --frozen-lockfile');
    expect(step).toEqual({ found: true, cached: false, done: true });
  });
});
