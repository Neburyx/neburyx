import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AGENT_IMAGE, BENCHMARK, NARROW, WIDE } from './widths.ts';

const root = join(import.meta.dirname, '..');

async function configWith(address: string | undefined) {
  vi.resetModules();
  if (address === undefined) vi.stubEnv('NEBURYX_UX_IMAGE_URL', undefined);
  else vi.stubEnv('NEBURYX_UX_IMAGE_URL', address);
  return (await import('../playwright.config.ts')).default;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the project that checks a running image', () => {
  it('does not exist without the image address, so pnpm test:ux and CI run what they ran', async () => {
    const config = await configWith(undefined);
    expect((config.projects ?? []).map((project) => project.name)).toEqual([WIDE, NARROW, BENCHMARK]);
    expect(Array.isArray(config.webServer) ? config.webServer.length : 0).toBe(4);
  });

  it('runs only the specs of its own folder, against the given address, and starts no local server', async () => {
    const config = await configWith('http://127.0.0.1:58000');
    const project = (config.projects ?? []).find((entry) => entry.name === AGENT_IMAGE);
    expect(project?.testDir).toBe('image-tests');
    expect(project?.use?.baseURL).toBe('http://127.0.0.1:58000');
    expect(config.webServer).toEqual([]);
    for (const other of (config.projects ?? []).filter((entry) => entry.name !== AGENT_IMAGE)) expect(other.testDir, other.name).toBeUndefined();
    expect(config.testDir).toBe('tests');
  });

  it('keeps its specs out of the folder the width projects read', () => {
    expect(readdirSync(join(root, 'image-tests'))).toEqual(['agent-image.spec.ts']);
    expect(readdirSync(join(root, 'tests')).filter((file) => file.includes('image'))).toEqual([]);
  });
});
