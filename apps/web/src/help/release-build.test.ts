// @vitest-environment node
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { build, loadConfigFromFile, type Plugin, type Rollup } from 'vite';
import { RELEASE_MARK_NAME } from './release-version.js';

const CONFIG = fileURLToPath(new URL('../../vite.config.ts', import.meta.url));
const saved = process.env['NEBURYX_VERSION'];

afterEach(() => {
  if (saved === undefined) delete process.env['NEBURYX_VERSION'];
  else process.env['NEBURYX_VERSION'] = saved;
});

function setEnv(env: string | undefined): void {
  if (env === undefined) delete process.env['NEBURYX_VERSION'];
  else process.env['NEBURYX_VERSION'] = env;
}

type Situation = { readonly command: 'build' | 'serve'; readonly mode: string };
const PRODUCTION_BUILD: Situation = { command: 'build', mode: 'production' };

async function configFor(env: string | undefined, situation: Situation) {
  setEnv(env);
  const loaded = await loadConfigFromFile(situation, CONFIG);
  if (loaded === null) throw new Error('the web build configuration cannot be loaded');
  return loaded.config;
}

/** What the web build puts in for the version, as the source text the bundler substitutes. */
async function definedVersion(env: string | undefined, situation: Situation = PRODUCTION_BUILD): Promise<unknown> {
  return (await configFor(env, situation)).define?.['__NEBURYX_VERSION__'];
}

/** The tags the build's page transform adds to the entry page. */
async function pageTagsFor(env: string | undefined): Promise<unknown> {
  const plugin = ((await configFor(env, PRODUCTION_BUILD)).plugins as Plugin[]).find((candidate) => candidate.name === 'release-version-mark');
  const hook = plugin?.transformIndexHtml;
  if (typeof hook !== 'function') throw new Error('the page transform of the release mark is missing');
  return hook.call({} as never, '<html></html>', {} as never);
}

describe('the version the web build is given', () => {
  it('is the version the build names, for a production build', async () => {
    expect(await definedVersion('1.2.3')).toBe('"1.2.3"');
  });

  it.each([undefined, ''])('is none when NEBURYX_VERSION is %j, for a source build', async (env) => {
    expect(await definedVersion(env)).toBe('""');
  });

  it.each(['v1.2.3', '1.2', 'main', '1.2.3 '])('stops a production build when NEBURYX_VERSION is %j, so no other text reaches a link', async (env) => {
    await expect(definedVersion(env)).rejects.toThrow(/NEBURYX_VERSION must look like/);
  });

  it.each<[string, Situation]>([
    ['the development server', { command: 'serve', mode: 'development' }],
    ['the development server in production mode', { command: 'serve', mode: 'production' }],
    ['the browser-test build', { command: 'build', mode: 'ux' }],
  ])('is none for %s even when the environment holds a version or a value that is not one', async (_name, situation) => {
    expect(await definedVersion('1.2.3', situation)).toBe('""');
    expect(await definedVersion('not a version', situation)).toBe('""');
  });
});

describe('the release mark of the built page', () => {
  it('names the release in a meta tag when the build has a version', async () => {
    expect(await pageTagsFor('1.2.3')).toEqual([{ tag: 'meta', attrs: { name: RELEASE_MARK_NAME, content: '1.2.3' }, injectTo: 'head' }]);
  });

  it.each([undefined, ''])('adds nothing when NEBURYX_VERSION is %j', async (env) => {
    expect(await pageTagsFor(env)).toEqual([]);
  });
});

/** The documentation links the real bundler makes of `help/links.ts` under the real configuration, as a module that runs. */
async function builtLinks(env: string | undefined): Promise<Record<string, string>> {
  setEnv(env);
  const result = (await build({
    configFile: CONFIG,
    mode: 'production',
    logLevel: 'silent',
    build: { write: false, lib: { entry: fileURLToPath(new URL('./links.ts', import.meta.url)), formats: ['es'], fileName: 'links' } },
  })) as Rollup.RollupOutput | Rollup.RollupOutput[];
  const output = (Array.isArray(result) ? result[0] : result)?.output.find((chunk): chunk is Rollup.OutputChunk => chunk.type === 'chunk');
  if (output === undefined) throw new Error('the bundle of the links module is missing');
  const module = (await import(`data:text/javascript;base64,${Buffer.from(output.code).toString('base64')}`)) as { HELP_LINKS: Record<string, string>; STYLE_RULES_GUIDE: string };
  return { ...module.HELP_LINKS, styleRulesGuide: module.STYLE_RULES_GUIDE };
}

const DOCUMENTATION = ['documentation', 'demoData', 'installGuide', 'styleRulesGuide'] as const;

describe('the documentation links of the built app', () => {
  it('name the tag of the release in a build with a version, every one of them', async () => {
    const links = await builtLinks('4.5.6');
    expect(DOCUMENTATION.map((name) => links[name])).toEqual([
      'https://github.com/Neburyx/neburyx/tree/v4.5.6/docs',
      'https://github.com/Neburyx/neburyx/blob/v4.5.6/docs/try-with-demo-data.md',
      'https://github.com/Neburyx/neburyx/blob/v4.5.6/docs/install.md',
      'https://github.com/Neburyx/neburyx/blob/v4.5.6/docs/mapping-guide.md#style-rules',
    ]);
    expect(Object.values(links).filter((target) => /\/(?:blob|tree)\/main\b/u.test(target))).toEqual([]);
  });

  it('name main in a build with no version, every one of them', async () => {
    const links = await builtLinks(undefined);
    expect(DOCUMENTATION.map((name) => links[name])).toEqual([
      'https://github.com/Neburyx/neburyx/tree/main/docs',
      'https://github.com/Neburyx/neburyx/blob/main/docs/try-with-demo-data.md',
      'https://github.com/Neburyx/neburyx/blob/main/docs/install.md',
      'https://github.com/Neburyx/neburyx/blob/main/docs/mapping-guide.md#style-rules',
    ]);
    expect(Object.values(links).filter((target) => /\/v\d/u.test(target))).toEqual([]);
  });
});
