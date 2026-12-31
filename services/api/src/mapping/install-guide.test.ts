import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { READINESS_LIMIT_MS } from '../health/readiness.js';
import { parseMapping } from './load.js';
import { RETENTION_DEFAULTS } from './retention.js';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
const guide = read('docs/install.md');
const compose = read('deploy/compose/compose.yaml');
const example = read('deploy/compose/.env.example');
const composeReadme = read('deploy/compose/README.md');

function blocks(language: string): string[] {
  return [...guide.matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)```', 'g'))].map((match) => match[1] ?? '');
}

function section(heading: string): string {
  const start = guide.indexOf(`\n## ${heading}\n`);
  expect(start, heading).toBeGreaterThan(-1);
  const next = guide.indexOf('\n## ', start + 1);
  return guide.slice(start, next === -1 ? undefined : next);
}

describe('the install guide', () => {
  it('names only settings that the compose file or the settings example holds', () => {
    const names = new Set([...guide.matchAll(/\bNEBURYX_[A-Z0-9_]+\b/g)].map((match) => match[0]).filter((name) => !name.startsWith('NEBURYX_RELEASE_PLACEHOLDER_')));
    expect(names.size).toBeGreaterThan(0);
    for (const name of names) expect(compose.includes(name) || example.includes(name), name).toBe(true);
  });

  it('loads the mapping it shows, and the variables of its source.env example are the ones that mapping names', () => {
    const mappings = blocks('yaml').filter((block) => block.startsWith('sources:'));
    expect(mappings).toHaveLength(1);
    const mapping = parseMapping(mappings[0] ?? '', 'install.md');
    const source = mapping.sources[0];
    expect(source).toBeDefined();
    const shown = blocks('bash').find((block) => block.includes('source.env')) ?? '';
    const variables = [...shown.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((match) => match[1]);
    expect(variables).toEqual([source?.auth.usernameEnv, source?.auth.passwordEnv]);
  });

  it('shows a retention block that loads, with the defaults and range of the schema', () => {
    // shown commented out, so that copying the example pins nothing
    const block = blocks('yaml').find((text) => text.startsWith('# retention:')) ?? '';
    const loaded = parseMapping(`sources: []\n${block.replace(/^# /gm, '')}`, 'install.md');
    expect(loaded.retention).toMatchObject(RETENTION_DEFAULTS);
    const text = section('Retention');
    expect(text).toContain(`${RETENTION_DEFAULTS.deletedInvestigationsDays} and ${RETENTION_DEFAULTS.exportsDays} days`);
    expect(text).toContain('1 to 365');
  });

  it('states the readiness limit that the probe uses', () => {
    expect(section('Connect your Neo4j')).toContain(`${READINESS_LIMIT_MS / 1000} seconds`);
  });

  it('uses the product\'s own words for the read-only result and the exit codes of test-source', () => {
    const command = readFileSync(join(ROOT, 'services/api/src/source-test/command.ts'), 'utf8');
    for (const words of ['privileges inspected', 'not verified', 'write probe']) {
      expect(command, words).toContain(`'${words}'`);
      expect(guide, words).toContain(`Read-only: ${words}`);
    }
    expect(guide).toContain('Read-only: not verified');
    expect(guide).toMatch(/exit code is `0` for pass and warn, `1` for fail.*`2` for a usage error/);
    expect(guide).toMatch(/\| `0` \|[\s\S]*\| `1` \|[\s\S]*\| `2` \|/);
  });

  it('says the install is loopback only and shows how to confirm it, as the compose file publishes it', () => {
    expect(compose).toContain('"127.0.0.1:${NEBURYX_PORT:-8080}:8080"');
    const text = section('Loopback only');
    expect(text).toContain('docker compose port api 8080');
    expect(text).toContain('127.0.0.1:8080');
    expect(text).toContain('As shipped the app has no sign-in');
    expect(text).toContain('(identity.md)');
  });

  it('adds a source\'s login to source.env without losing what the file holds', () => {
    const command = blocks('bash').find((block) => block.includes('source.env')) ?? '';
    const folder = mkdtempSync(join(tmpdir(), 'source-env-'));
    try {
      writeFileSync(join(folder, 'source.env'), 'KEPT=value');
      chmodSync(join(folder, 'source.env'), 0o644);
      expect(spawnSync('bash', ['-c', command], { cwd: folder }).status).toBe(0);
      const written = readFileSync(join(folder, 'source.env'), 'utf8');
      expect(written).toMatch(/^KEPT=value$/m);
      expect(written).toMatch(/^MY_GRAPH_PASSWORD=/m);
      expect(statSync(join(folder, 'source.env')).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('writes no login where source.env cannot be made private', () => {
    const command = blocks('bash').find((block) => block.includes('source.env')) ?? '';
    const folder = mkdtempSync(join(tmpdir(), 'source-env-open-'));
    try {
      writeFileSync(join(folder, 'source.env'), 'KEPT=value\n');
      writeFileSync(join(folder, 'chmod'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      expect(spawnSync('bash', ['-c', command], { cwd: folder, env: { ...process.env, PATH: `${folder}:${process.env['PATH'] ?? ''}` } }).status).not.toBe(0);
      expect(readFileSync(join(folder, 'source.env'), 'utf8')).toBe('KEPT=value\n');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('says what rules that hide types ask of an upgrade: stop older processes, do not go back, restart after a change of marks', () => {
    const text = section('Upgrade');
    expect(text).toContain('upgrade every process and stop any older one');
    expect(text).toContain('do not go back to a release from before `hidden_types`');
    expect(text).toContain('Restart every process after one');
  });

  it('says what a roll back refuses, and that it applies nothing then', () => {
    const text = section('Roll back by one tag');
    expect(text).toContain('refused');
    expect(text).toContain('names the file and applies nothing');
  });

  it('names the Compose version the optional settings file needs, in the guide and the compose README', () => {
    expect(guide).toContain('Docker Compose 2.24 or later');
    expect(composeReadme).toContain('2.24');
  });

  it('is linked from the docs index and the compose README', () => {
    expect(read('docs/README.md')).toContain('(install.md)');
    expect(composeReadme).toContain('docs/install.md');
  });

  it('holds no planning label and no address or login that could be real', () => {
    expect(guide).not.toMatch(/\b(EP|OD|DM|Q|F|B|G)-?\d+(\.\d+)*\b/);
    const addresses = [...guide.matchAll(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g)].map((match) => match[0]);
    expect(addresses.filter((address) => address !== '127.0.0.1' && address !== '0.0.0.0')).toEqual([]);
  });
});

const WRITE_ENV_FILES = ['docs/install.md', 'deploy/demo/README.md', 'docs/demo-stack.md'] as const;
const DEMO_FLAVOUR = (file: string): boolean => file.startsWith('deploy/demo') || file === 'docs/demo-stack.md';

function dedent(block: string): string {
  const lines = block.split('\n');
  const indent = Math.min(...lines.filter((line) => line.trim() !== '').map((line) => /^ */.exec(line)?.[0].length ?? 0));
  return lines.map((line) => line.slice(indent)).join('\n');
}

/** The commands that write `.env`: one in each file, except the install guide, which has the one of the published image and the one of an image built from source. */
function writeEnvCommands(file: string): string[] {
  const blocks = [...read(file).matchAll(/```bash\n([\s\S]*?)```/g)].map((match) => dedent(match[1] ?? '')).filter((block) => block.includes('cat > .env'));
  expect(blocks, file).toHaveLength(file === 'docs/install.md' ? 2 : 1);
  return blocks.map((block) => {
    const lines = block.split('\n');
    const start = lines.findIndex((line) => line.startsWith('[ -e .env ]'));
    const end = lines.findIndex((line, at) => at > start && line === ')');
    expect([start, end].every((position) => position >= 0), `${file}: the command that writes .env is not closed by a line that is only ")"`).toBe(true);
    return lines.slice(start, end + 1).join('\n');
  });
}

const PUBLISHED = (command: string): boolean => command.includes('NEBURYX_IMAGE=ghcr.io/neburyx/neburyx');

function parseEnv(text: string): Record<string, string> {
  return Object.fromEntries(text.split('\n').filter((line) => /^[A-Z0-9_]+=/.test(line)).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
}

function requiredBy(composePath: string): string[] {
  return [...new Set([...read(composePath).matchAll(/\$\{([A-Z_]+):\?/g)].map((match) => match[1] ?? ''))];
}

describe('the one command that writes .env', () => {
  it.each(WRITE_ENV_FILES)('in %s writes every required setting with a value that follows its rule, mode 0600, and never overwrites', (file) => {
    for (const command of writeEnvCommands(file)) {
      const folder = mkdtempSync(join(tmpdir(), 'write-env-'));
      try {
        const first = spawnSync('bash', ['-c', command], { cwd: folder, encoding: 'utf8' });
        expect(first.status, first.stderr).toBe(0);
        const written = readFileSync(join(folder, '.env'), 'utf8');
        expect(statSync(join(folder, '.env')).mode & 0o777).toBe(0o600);
        const values = parseEnv(written);
        const required = requiredBy(DEMO_FLAVOUR(file) ? 'deploy/demo/compose.yaml' : 'deploy/compose/compose.yaml');
        for (const name of required) expect(values, name).toHaveProperty(name);
        for (const name of ['NEBURYX_DB_ADMIN_PASSWORD', 'NEBURYX_DB_MIGRATION_PASSWORD', 'NEBURYX_DB_APP_PASSWORD']) expect(values[name], name).toMatch(/^[A-Za-z0-9]{48}$/);
        const key = Buffer.from(values['NEBURYX_CURSOR_KEY'] ?? '', 'base64');
        expect(key.length).toBeGreaterThanOrEqual(32);
        expect(key.toString('base64')).toBe(values['NEBURYX_CURSOR_KEY']);
        if (DEMO_FLAVOUR(file)) expect(values['DEMO_NEO4J_PASSWORD']?.length ?? 0).toBeGreaterThanOrEqual(8);
        if (PUBLISHED(command)) {
          expect(values['NEBURYX_IMAGE']).toBe('ghcr.io/neburyx/neburyx');
          expect(values['NEBURYX_TAG']).toMatch(/^\d+\.\d+\.\d+$/);
        } else {
          expect(values, `${file}: an image built from source needs no image setting`).not.toHaveProperty('NEBURYX_TAG');
          expect(values).not.toHaveProperty('NEBURYX_IMAGE');
        }

        mkdirSync(join(folder, 'other'));
        const before = spawnSync('bash', ['-c', 'umask'], { encoding: 'utf8' }).stdout;
        const after = spawnSync('bash', ['-c', `${command}\numask`], { cwd: join(folder, 'other'), encoding: 'utf8' });
        expect(after.stdout.trim().split('\n').at(-1)).toBe(before.trim());

        const second = spawnSync('bash', ['-c', command], { cwd: folder, encoding: 'utf8' });
        expect(second.stdout).toContain('.env exists');
        expect(readFileSync(join(folder, '.env'), 'utf8')).toBe(written);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }
  });

  it('is one recipe for the image built from source: the same command, naming the image neburyx, in every document that builds it', () => {
    const BUILD = 'docker build -f deploy/docker/Dockerfile -t neburyx .';
    for (const file of ['docs/install.md', 'docs/demo-stack.md']) expect(read(file), file).toContain(BUILD);
    for (const file of ['docs/install.md', 'docs/demo-stack.md', 'deploy/demo/README.md', 'deploy/compose/README.md']) expect(read(file), file).not.toContain('neburyx:local');
    const sourceOnly = writeEnvCommands('docs/install.md').filter((command) => !PUBLISHED(command));
    expect(sourceOnly).toHaveLength(1);
    expect(writeEnvCommands('docs/install.md').filter(PUBLISHED)).toHaveLength(1);
  });

  it('gives the published image the tag of the release whose files it downloads', () => {
    const published = writeEnvCommands('docs/install.md').find(PUBLISHED) ?? '';
    const tag = /NEBURYX_TAG=(\d+\.\d+\.\d+)/.exec(published)?.[1];
    expect(tag).toBeDefined();
    expect(guide).toContain(`/v${tag}/deploy/compose/compose.yaml`);
  });

  it.each(WRITE_ENV_FILES)('is explained in %s: never overwrites, a changed password later is not its job, never commit, where the failed check\'s message is', (file) => {
    const text = read(file);
    for (const phrase of ['refuses to touch a `.env` that already exists', 'Changing a password after the first start is not done by this command', 'Never commit `.env`', 'docker compose logs']) expect(text, `${file}: ${phrase}`).toContain(phrase);
  });

  it.each(WRITE_ENV_FILES)('is the step in %s, and filling in by hand comes after it', (file) => {
    const text = read(file);
    const step = text.indexOf('cat > .env');
    expect(step, file).toBeGreaterThan(-1);
    expect(text.indexOf('cp .env.example .env', step), file).toBeGreaterThan(step);
    expect(text.indexOf('cp .env.example .env'), file).toBeGreaterThan(step);
  });

  it('tells the by-hand reader of a source build to leave the image settings out', () => {
    const text = read('docs/install.md');
    expect(text.slice(text.indexOf('cp .env.example .env', text.indexOf('cat > .env')))).toContain('Leave `NEBURYX_IMAGE` and `NEBURYX_TAG` commented out');
  });

  it.each(['docs/install.md', 'deploy/compose/README.md', 'deploy/demo/README.md', 'docs/demo-stack.md'])('in %s, next to up --wait, says to run docker compose logs with the name of the service that failed', (file) => {
    const text = read(file).replace(/\s+/g, ' ');
    const service = 'NEBURYX_CURSOR_KEY-base64-of-at-least-32-bytes';
    expect(text, file).toContain(`docker compose logs ${service}`);
    expect(text, file).toContain("didn't complete successfully");
    expect(compose).toContain(`  ${service}:`);
  });
});
