// @vitest-environment node
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfigFromFile, type Plugin } from 'vite';
import { RELEASE_MARK_NAME } from './release-version.js';

const CONFIG = fileURLToPath(new URL('../../vite.config.ts', import.meta.url));
const saved = process.env['NEBURYX_VERSION'];

afterEach(() => {
  if (saved === undefined) delete process.env['NEBURYX_VERSION'];
  else process.env['NEBURYX_VERSION'] = saved;
});

/** What the web build puts in for the version, as the source text the bundler substitutes. */
async function definedVersion(env: string | undefined): Promise<unknown> {
  if (env === undefined) delete process.env['NEBURYX_VERSION'];
  else process.env['NEBURYX_VERSION'] = env;
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, CONFIG);
  return (loaded?.config.define as Record<string, unknown> | undefined)?.['__NEBURYX_VERSION__'];
}

describe('the version the web build is given', () => {
  it('is the version the build names, for a release build', async () => {
    expect(await definedVersion('1.2.3')).toBe('"1.2.3"');
  });

  it.each([undefined, ''])('is none when NEBURYX_VERSION is %j, for a development, test or source build', async (env) => {
    expect(await definedVersion(env)).toBe('""');
  });

  it.each(['v1.2.3', '1.2', 'main', '1.2.3 '])('stops the build when NEBURYX_VERSION is %j, so no other text reaches a link', async (env) => {
    await expect(definedVersion(env)).rejects.toThrow(/NEBURYX_VERSION must look like/);
  });
});

/** The tags the build's page transform adds to the entry page. */
async function pageTagsFor(env: string | undefined): Promise<unknown> {
  if (env === undefined) delete process.env['NEBURYX_VERSION'];
  else process.env['NEBURYX_VERSION'] = env;
  const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, CONFIG);
  const plugin = (loaded?.config.plugins as Plugin[] | undefined)?.find((candidate) => candidate.name === 'release-version-mark');
  const hook = plugin?.transformIndexHtml;
  if (typeof hook !== 'function') throw new Error('the page transform of the release mark is missing');
  return hook.call({} as never, '<html></html>', {} as never);
}

describe('the release mark of the built page', () => {
  it('names the release in a meta tag when the build has a version', async () => {
    expect(await pageTagsFor('1.2.3')).toEqual([{ tag: 'meta', attrs: { name: RELEASE_MARK_NAME, content: '1.2.3' }, injectTo: 'head' }]);
  });

  it.each([undefined, ''])('adds nothing when NEBURYX_VERSION is %j', async (env) => {
    expect(await pageTagsFor(env)).toEqual([]);
  });
});
