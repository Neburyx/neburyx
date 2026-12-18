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
    const kept = /^curl -fsSLO (\S+)$/.exec(line);
    if (kept !== null) return [{ saveAs: (kept[1] ?? '').split('/').at(-1) ?? '', address: kept[1] ?? '' }];
    const named = /^curl -fsSL -o (\S+) (\S+)$/.exec(line);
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
  });

  it('each name a file that is in the repository', () => {
    for (const address of addresses) {
      expect(address.path.startsWith('deploy/compose/'), `${address.file}: ${address.path}`).toBe(true);
      expect(existsSync(join(REPOSITORY_ROOT, address.path)), `${address.file}: ${address.path}`).toBe(true);
    }
  });

  it('are the files the compose file needs next to it: its compose file, its one script and the sample mapping, and nothing is left out', () => {
    const files = downloads();
    expect(files.map((file) => file.saveAs)).toEqual(['compose.yaml', 'initdb/10-roles.sh', 'config/neburyx.yaml']);
    const sources = files.map((file) => /\/deploy\/compose\/(.+)$/.exec(file.address)?.[1]);
    expect(sources).toEqual(['compose.yaml', 'initdb/10-roles.sh', 'config/neburyx.example.yaml']);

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
    expect(readdirSync(join(REPOSITORY_ROOT, 'deploy/compose/initdb'))).toEqual(['10-roles.sh']);
    expect(readdirSync(join(REPOSITORY_ROOT, 'deploy/compose/config')).filter((name) => name.endsWith('.example.yaml'))).toEqual(['neburyx.example.yaml']);
  });

  const hasCurl = spawnSync('curl', ['--version']).status === 0;
  it.skipIf(!hasCurl)('work as a block: run with the addresses pointed at this checkout, the block makes the folder and the three files, as they are in the repository, with the script executable', () => {
    const block = install.blocks().find((candidate) => candidate.info === 'bash' && candidate.text.includes('curl -fsSL'))?.text ?? '';
    const local = block.replace(/https:\/\/raw\.githubusercontent\.com\/Neburyx\/neburyx\/v\d+\.\d+\.\d+\//g, `file://${REPOSITORY_ROOT.replace(/\/$/, '')}/`);
    expect(local).not.toBe(block);
    const folder = mkdtempSync(join(tmpdir(), 'no-clone-'));
    try {
      const outcome = spawnSync('bash', ['-c', `set -e\n${local}`], { cwd: folder, encoding: 'utf8' });
      expect(outcome.status, outcome.stderr).toBe(0);
      const made = join(folder, 'neburyx-install');
      expect(readFileSync(join(made, 'compose.yaml'), 'utf8')).toBe(read('deploy/compose/compose.yaml'));
      expect(readFileSync(join(made, 'initdb/10-roles.sh'), 'utf8')).toBe(read('deploy/compose/initdb/10-roles.sh'));
      expect(readFileSync(join(made, 'config/neburyx.yaml'), 'utf8')).toBe(read('deploy/compose/config/neburyx.example.yaml'));
      expect(statSync(join(made, 'initdb/10-roles.sh')).mode & 0o111).not.toBe(0);
      expect(outcome.stdout).toContain('10-roles.sh');
    } finally {
      chmodSync(folder, 0o700);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('are said to need a new tag at each release, where a release is described', () => {
    const release = read('deploy/release/README.md');
    expect(release).toContain('docs/install.md');
    expect(release).toContain('docs/compose-template.md');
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
    ['2. `initdb/10-roles.sh`', 'deploy/compose/initdb/10-roles.sh'],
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

  it('say that the demo needs a clone and the install does not, and give the one clone command', () => {
    const [demo, installation, source] = rows('README.md');
    expect(demo).toContain('a clone of the repository');
    expect(installation).toContain('**no clone**');
    expect(source).toContain('the clone');
    expect(new Doc('README.md').text).toContain('`git clone https://github.com/Neburyx/neburyx neburyx`');
    expect(install.text).toContain('git clone https://github.com/Neburyx/neburyx neburyx');
  });

  it('are the first thing after the introduction of the README and of the install guide', () => {
    const readme = new Doc('README.md');
    expect(readme.headings().filter((heading) => heading.level === 2)[0]?.text).toBe('Start here: which path do I take?');
    expect(install.headings().filter((heading) => heading.level === 2)[0]?.text).toBe('Which path do I take?');
  });
});

