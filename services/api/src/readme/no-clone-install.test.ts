import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { Doc, REPOSITORY_ROOT } from '../testing/doc.js';

const read = (path: string): string => readFileSync(join(REPOSITORY_ROOT, path), 'utf8');
const install = new Doc('docs/install.md');
const template = new Doc('docs/compose-template.md');
const composeText = read('deploy/compose/compose.yaml');

const PACKS = ['banking-fraud', 'insurance-claims'] as const;
const RAW = /https:\/\/raw\.githubusercontent\.com\/Neburyx\/neburyx\/([^/\s)`'"]+)\/([^\s)`'"]+)/g;
const PUBLIC_DOCS = ['README.md', ...readdirSync(join(REPOSITORY_ROOT, 'docs')).filter((name) => name.endsWith('.md')).map((name) => `docs/${name}`), 'deploy/compose/README.md', 'deploy/demo/README.md', 'deploy/release/README.md'];

interface Address {
  readonly file: string;
  readonly tag: string;
  readonly path: string;
}

// the release README names the form of the address, with a placeholder for the version
const addresses: Address[] = PUBLIC_DOCS.filter((file) => file !== 'deploy/release/README.md').flatMap((file) => [...read(file).matchAll(RAW)].map((match) => ({ file, tag: match[1] ?? '', path: match[2] ?? '' })));

/** The files the install downloads, from the curl lines of the one block in the install guide: the name it saves each as, and the address. */
function downloads(): { readonly saveAs: string; readonly address: string }[] {
  const block = install.blocks().find((candidate) => candidate.info === 'bash' && candidate.text.includes('curl -fsSL'));
  expect(block, 'the install guide has a block of curl lines').toBeDefined();
  return (block?.text ?? '').split('\n').flatMap((line) => {
    const kept = /^\s*(?:&& )?curl -fsSLO (\S+)(?: \\)?$/.exec(line);
    if (kept !== null) return [{ saveAs: (kept[1] ?? '').split('/').at(-1) ?? '', address: kept[1] ?? '' }];
    const named = /^\s*(?:&& )?curl -fsSL -o (\S+) (\S+)(?: \\)?$/.exec(line);
    return named === null ? [] : [{ saveAs: named[1] ?? '', address: named[2] ?? '' }];
  });
}

describe('the addresses of the files that the install downloads', () => {
  it('are there, in the install guide and the page of copies, and every one names a tag, never a branch', () => {
    expect(addresses.filter((address) => address.file === 'docs/install.md').length).toBeGreaterThanOrEqual(3);
    for (const address of addresses) expect(address.tag, `${address.file}: ${address.path}`).toMatch(/^v\d+\.\d+\.\d+$/);
  });

  it('all use one tag, and it is the tag the docs show for the published image', () => {
    const tags = new Set(addresses.map((address) => address.tag));
    expect([...tags]).toHaveLength(1);
    const tag = [...tags][0] ?? '';
    const version = tag.replace(/^v/, '');
    const shown = PUBLIC_DOCS.flatMap((file) => [...read(file).matchAll(/NEBURYX_TAG=(\d+\.\d+\.\d+)|ghcr\.io\/neburyx\/neburyx:(\d+\.\d+\.\d+)/g)].map((match) => ({ file, version: match[1] ?? match[2] ?? '' })));
    expect(shown.length).toBeGreaterThan(0);
    for (const entry of shown) expect(entry.version, `${entry.file} shows a tag for the published image`).toBe(version);
    for (const file of ['docs/install.md', 'docs/compose-template.md']) expect(shown.some((entry) => entry.file === file), file).toBe(true);
    for (const file of ['docs/try-with-demo-data.md', 'docs/demo-seed.md']) expect(addresses.some((address) => address.file === file) || file === 'docs/demo-seed.md', file).toBe(true);
  });

  it('each name a file that is in the repository, for each pack where the address holds the pack variable', () => {
    for (const address of addresses) {
      expect(['deploy/compose/', 'domain-packs/', 'tools/demo-graph/seeds/'].some((folder) => address.path.startsWith(folder)), `${address.file}: ${address.path}`).toBe(true);
      for (const pack of address.path.includes('$PACK') ? PACKS : [undefined]) {
        const path = pack === undefined ? address.path : address.path.replace('$PACK', pack);
        expect(existsSync(join(REPOSITORY_ROOT, path)), `${address.file}: ${path}`).toBe(true);
      }
    }
  });

  it('are the files the compose file needs next to it: its compose file, its one script and the sample mapping, and nothing is left out', () => {
    const files = downloads();
    expect(files.map((file) => file.saveAs)).toEqual(['compose.yaml', 'initdb/10-roles.sql', 'config/neburyx.yaml']);
    const sources = files.map((file) => /\/deploy\/compose\/(.+)$/.exec(file.address)?.[1]);
    expect(sources).toEqual(['compose.yaml', 'initdb/10-roles.sql', 'config/neburyx.example.yaml']);

    const compose = parse(composeText) as { services: Record<string, { volumes?: string[]; env_file?: { path: string; required: boolean }[] }> };
    const mounts = new Set<string>();
    const optional = new Set<string>();
    for (const service of Object.values(compose.services)) {
      for (const volume of service.volumes ?? []) {
        const source = (volume.replace('${NEBURYX_CONFIG_DIR:-./config}', './config').split(':')[0] ?? '');
        if (source.startsWith('./')) mounts.add(source);
      }
      for (const entry of service.env_file ?? []) {
        expect(entry.required, 'a settings file the compose file needs would have to be downloaded too').toBe(false);
        optional.add(entry.path);
      }
    }
    expect([...mounts].sort(), 'a new mount of the compose file needs a new download in docs/install.md and a new block in docs/compose-template.md').toEqual(['./config', './initdb']);
    expect([...optional]).toEqual(['./source.env']);
    expect(readdirSync(join(REPOSITORY_ROOT, 'deploy/compose/initdb'))).toEqual(['10-roles.sql']);
    expect(readdirSync(join(REPOSITORY_ROOT, 'deploy/compose/config')).filter((name) => name.endsWith('.example.yaml'))).toEqual(['neburyx.example.yaml']);
  });

  it('hold a role script the database reads without the executable bit, and the guides ask for no chmod of it', () => {
    const script = join(REPOSITORY_ROOT, 'deploy/compose/initdb/10-roles.sql');
    expect(statSync(script).mode & 0o111, 'a bind mount on some systems shows a file as executable and then cannot run it: the script must be read, not run').toBe(0);
    expect(read('deploy/compose/initdb/10-roles.sql')).not.toMatch(/^#!/);
    for (const text of [install.text, template.text]) expect(text).not.toMatch(/chmod \+x initdb\/10-roles\.sql/);
  });

  const hasCurl = spawnSync('curl', ['--version']).status === 0;
  it.skipIf(!hasCurl)('work as a block: run with the addresses pointed at this checkout, the block makes the folder and the three files, as they are in the repository, and none of them is executable: a plain download works', () => {
    const block = install.blocks().find((candidate) => candidate.info === 'bash' && candidate.text.includes('curl -fsSL'))?.text ?? '';
    const local = block.replace(/https:\/\/raw\.githubusercontent\.com\/Neburyx\/neburyx\/v\d+\.\d+\.\d+\//g, `file://${REPOSITORY_ROOT.replace(/\/$/, '')}/`);
    expect(local).not.toBe(block);
    const folder = mkdtempSync(join(tmpdir(), 'no-clone-'));
    try {
      // run as typed, with no `set -e`: the block has to stop by itself when a step fails
      const outcome = spawnSync('bash', ['-c', local], { cwd: folder, encoding: 'utf8' });
      expect(outcome.status, outcome.stderr).toBe(0);
      const made = join(folder, 'neburyx-install');
      expect(readFileSync(join(made, 'compose.yaml'), 'utf8')).toBe(read('deploy/compose/compose.yaml'));
      expect(readFileSync(join(made, 'initdb/10-roles.sql'), 'utf8')).toBe(read('deploy/compose/initdb/10-roles.sql'));
      expect(readFileSync(join(made, 'config/neburyx.yaml'), 'utf8')).toBe(read('deploy/compose/config/neburyx.example.yaml'));
      expect(statSync(join(made, 'initdb/10-roles.sql')).mode & 0o111, 'a plain download is not executable, and the database must start with it').toBe(0);
      expect(outcome.stdout).toContain('10-roles.sql');
    } finally {
      chmodSync(folder, 0o700);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it.skipIf(!hasCurl)('stop at the first failed download, and leave an existing folder as it is', () => {
    const block = install.blocks().find((candidate) => candidate.info === 'bash' && candidate.text.includes('curl -fsSL'))?.text ?? '';
    const folder = mkdtempSync(join(tmpdir(), 'no-clone-fail-'));
    try {
      const broken = block.replace(/https:\/\/raw\.githubusercontent\.com\/Neburyx\/neburyx\/v\d+\.\d+\.\d+\//g, `file://${folder}/missing/`);
      const failed = spawnSync('bash', ['-c', `${broken}\necho "next: $(pwd)"`], { cwd: folder, encoding: 'utf8' });
      expect(failed.stdout).not.toContain('10-roles.sql');
      expect(existsSync(join(folder, 'neburyx-install', 'initdb', '10-roles.sql'))).toBe(false);
      const again = spawnSync('bash', ['-c', `${broken}\necho "after: $(ls neburyx-install | wc -l)"`], { cwd: folder, encoding: 'utf8' });
      expect(again.stdout).toContain('neburyx-install already exists: nothing was changed');
    } finally {
      chmodSync(folder, 0o700);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('are said to need a new tag at each release, where a release is described', () => {
    const release = read('deploy/release/README.md');
    expect(release).toContain('docs/install.md');
    expect(release).toContain('docs/compose-template.md');
    expect(release).toContain('docs/try-with-demo-data.md');
    expect(release).toContain('docs/ai-preview.md');
    expect(release).toContain('NEBURYX_TAG');
    expect(release).toContain('The tag in the install docs');
    expect(release).toContain('Before you push a release tag, change the version in all of these to the new one');
  });
});

describe('the page of copies', () => {
  const sections = template.text.split(/^## /m).slice(1);
  const fenced = (section: string): { readonly info: string; readonly body: string }[] => [...section.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map((match) => ({ info: match[1] ?? '', body: match[2] ?? '' }));
  const FILES: readonly (readonly [string, string])[] = [
    ['1. `compose.yaml`', 'deploy/compose/compose.yaml'],
    ['2. `initdb/10-roles.sql`', 'deploy/compose/initdb/10-roles.sql'],
    ['3. `config/neburyx.yaml`', 'deploy/compose/config/neburyx.example.yaml'],
    ['5. Every optional setting (`.env.example`)', 'deploy/compose/.env.example'],
  ];

  it.each(FILES)('holds, in its own block under "%s", the file %s byte for byte', (heading, path) => {
    const section = sections.find((candidate) => candidate.startsWith(`${heading}\n`));
    expect(section, heading).toBeDefined();
    const blocks = fenced(section ?? '');
    expect(blocks, heading).toHaveLength(1);
    expect(blocks[0]?.body).toBe(read(path));
  });

  it('has a one-line description of what to change in each section', () => {
    for (const [heading] of FILES) {
      const section = sections.find((candidate) => candidate.startsWith(`${heading}\n`)) ?? '';
      expect(section, heading).toMatch(/\*\*(Change nothing|Change nothing to start)\b/);
    }
  });

  it('holds a .env that names exactly the settings the compose file requires, the published image and its tag, each with a value that tells what to do', () => {
    const section = sections.find((candidate) => candidate.startsWith('4. `.env`\n')) ?? '';
    const [block] = fenced(section);
    const lines = (block?.body ?? '').split('\n').filter((line) => line !== '');
    const names = lines.map((line) => line.split('=')[0]);
    const required = [...new Set([...composeText.matchAll(/\$\{([A-Z_]+):\?/g)].map((match) => match[1] ?? ''))];
    expect(names).toEqual([...required.filter((name) => name !== 'NEBURYX_CURSOR_KEY'), 'NEBURYX_CURSOR_KEY', 'NEBURYX_IMAGE', 'NEBURYX_TAG']);
    for (const line of lines.filter((candidate) => /^NEBURYX_(DB_|CURSOR)/.test(candidate))) expect(line).toMatch(/=REPLACE-/);
    expect(lines).toContain('NEBURYX_IMAGE=ghcr.io/neburyx/neburyx');
    expect(lines.find((line) => line.startsWith('NEBURYX_TAG='))).toBe(`NEBURYX_TAG=${addresses[0]?.tag.replace(/^v/, '')}`);
    expect(section).toContain('openssl rand -hex 24');
    expect(section).toContain('openssl rand -base64 32');
  });

  it('is linked from the docs index and the install guide, and its links resolve', () => {
    expect(read('docs/README.md')).toContain('(compose-template.md)');
    expect(install.text).toContain('(compose-template.md)');
    for (const link of template.links().filter((candidate) => !/^[a-z]+:/.test(candidate.target))) {
      const resolved = template.resolveLink(link.target);
      expect([link.target, resolved.exists, resolved.anchorFound]).toEqual([link.target, true, true]);
    }
  });
});

describe('the three paths', () => {
  const rows = (path: string): string[] => new Doc(path).lines.filter((line) => /^\| \*\*[ABC]\. /.test(line));

  it('are named in the same order, with the same words, who they are for, what they need and how long they take, in the README and the install guide', () => {
    const readme = rows('README.md');
    expect(readme).toHaveLength(3);
    expect(readme.map((row) => /^\| \*\*([ABC])\. /.exec(row)?.[1])).toEqual(['A', 'B', 'C']);
    expect(rows('docs/install.md')).toEqual(readme);
  });

  it('put the install on your own graph database first as the default, then demo data for a reader with none, then the build, and say which need a clone', () => {
    const [installation, demo, source] = rows('README.md');
    expect(installation).toContain('A. Install on my own graph database');
    expect(installation).toContain('(the default)');
    expect(installation).toContain('**no clone**');
    expect(demo).toContain('I have no data yet');
    expect(demo).toContain('**no clone**');
    expect(source).toContain('**a clone of the repository**');
    expect(new Doc('README.md').text).toContain('`git clone https://github.com/Neburyx/neburyx neburyx`');
    expect(install.text).toContain('git clone https://github.com/Neburyx/neburyx neburyx');
  });

  it('are the first thing after the introduction of the README and of the install guide', () => {
    const readme = new Doc('README.md');
    expect(readme.headings().filter((heading) => heading.level === 2)[0]?.text).toBe('Start here: which path do I take?');
    expect(install.headings().filter((heading) => heading.level === 2)[0]?.text).toBe('Which path do I take?');
  });

  it('keep the README short and keep its Quickstart heading', () => {
    const readme = new Doc('README.md');
    expect(readme.headings().some((heading) => heading.level === 2 && heading.text === 'Quickstart')).toBe(true);
    expect(readme.lines.length).toBeLessThan(200);
    expect(readme.text).not.toMatch(/Open demo case|Find the accounts|Heavy operation/);
  });
});

describe('the demo-data page and its page of copies', () => {
  const demo = new Doc('docs/try-with-demo-data.md');
  const seeds = new Doc('docs/demo-seed.md');
  const mappingOf = (pack: string): { sources: { id: string; uri: string; synthetic?: boolean; auth: { username_env: string; password_env: string } }[] } => parse(read(`domain-packs/${pack}/neburyx.yaml`)) as never;
  const GRAPH: Record<(typeof PACKS)[number], string> = { 'banking-fraud': 'demo-banking-graph', 'insurance-claims': 'demo-insurance-graph' };

  it('names, for each pack, the container that the mapping of the pack reaches its Neo4j at, and the login variables that the mapping names', () => {
    for (const pack of PACKS) {
      const [source] = mappingOf(pack).sources;
      expect(source?.uri, pack).toBe(`bolt://${GRAPH[pack]}:7687`);
      expect(source?.synthetic, pack).toBe(true);
      expect(demo.text, pack).toContain(`PACK=${pack}\nGRAPH=${GRAPH[pack]}`);
      expect(demo.text).toContain(`${source?.auth.username_env}=neo4j`);
      expect(demo.text).toContain(`${source?.auth.password_env}=%s`);
    }
  });

  it('puts the throwaway Neo4j on the network the compose file makes, with the image that the demo uses', () => {
    const project = /^name: (\S+)$/m.exec(composeText)?.[1];
    expect(project).toBe('neburyx');
    expect(demo.text).toContain('--network "$NET"');
    expect(demo.text).toContain('`network: neburyx_default`');
    expect(demo.text).toContain('docker compose ps -q api');
    const image = /NEBURYX_DEMO_NEO4J_IMAGE:-(neo4j:[\d.]+)\}/.exec(read('deploy/demo/compose.yaml'))?.[1];
    expect(image).toBeDefined();
    expect(demo.text).toContain(` ${image}; then\n`);
  });

  it('downloads the script and the mapping of the chosen pack, to the names the compose file and the later steps use', () => {
    const own = addresses.filter((address) => address.file === 'docs/try-with-demo-data.md').map((address) => address.path);
    expect(own).toContain('tools/demo-graph/seeds/$PACK.cypher');
    expect(own).toContain('domain-packs/$PACK/neburyx.yaml');
    expect(demo.text).toContain('curl -fsSL -o demo-data.cypher ');
    expect(demo.text).toContain('curl -fsSL -o config/neburyx.yaml ');
    expect(demo.text).toContain('curl -fsSL -o config/neburyx.yaml https://raw.githubusercontent.com/Neburyx/neburyx/');
  });

  it('gives every step a folder to run in and a line that says what the reader should see', () => {
    const steps = demo.text.split(/^## Step \d\./m).slice(1);
    expect(steps).toHaveLength(5);
    for (const step of steps) {
      expect(step).toMatch(/\*\*Run in:\*\*|\*\*You should see\*\*/);
      expect(step).toContain('**You should see**');
    }
    expect(demo.text).toMatch(/## If something goes wrong\n/);
    expect(demo.text).toMatch(/## Clean up\n/);
  });

  it('is linked from the README, the install guide and the docs index, and its links and those of the page of copies resolve', () => {
    for (const file of ['README.md', 'docs/install.md', 'docs/README.md']) expect(read(file), file).toContain('try-with-demo-data.md');
    expect(read('docs/README.md')).toContain('(demo-seed.md)');
    expect(read('docs/README.md')).toContain('(demo-stack.md)');
    for (const doc of [demo, seeds, new Doc('docs/demo-stack.md')]) {
      for (const link of doc.links().filter((candidate) => !/^[a-z]+:/.test(candidate.target))) {
        const resolved = doc.resolveLink(link.target);
        expect([link.target, resolved.exists, resolved.anchorFound]).toEqual([link.target, true, true]);
      }
    }
  });

  it.each(PACKS)('holds, for the %s pack, the script and the mapping byte for byte', (pack) => {
    const heading = pack === 'banking-fraud' ? 'The banking pack' : 'The insurance pack';
    const section = seeds.text.split(/^## /m).find((candidate) => candidate.startsWith(`${heading}\n`)) ?? '';
    const blocks = [...section.matchAll(/^```(\w*)\n([\s\S]*?)^```$/gm)].map((match) => ({ info: match[1], body: match[2] }));
    expect(blocks.map((block) => block.info)).toEqual(['cypher', 'yaml']);
    expect(blocks[0]?.body).toBe(read(`tools/demo-graph/seeds/${pack}.cypher`));
    expect(blocks[1]?.body).toBe(read(`domain-packs/${pack}/neburyx.yaml`));
    expect(section).toContain(`Neo4j at \`bolt://${GRAPH[pack]}:7687\``);
  });
});
