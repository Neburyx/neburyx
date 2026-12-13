import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProfileExtension } from '@neburyx/contracts';
import { stringify } from 'yaml';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const applied = vi.hoisted(() => ({ calls: [] as { eeDirectory?: string }[] }));
vi.mock('./run.js', () => ({ migrate: async (options: { eeDirectory?: string }) => (applied.calls.push({ ...(options.eeDirectory === undefined ? {} : { eeDirectory: options.eeDirectory }) }), { status: 'done', applied: [] }) }));

const { runMigrateCommand } = await import('./command.js');
const { AGENT_NOT_IN_BUILD_MESSAGE } = await import('../profile/ai-enablement.js');

const folder = mkdtempSync(join(tmpdir(), 'migrate-command-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
beforeEach(() => void (applied.calls.length = 0));

const DATABASE = { DATABASE_MIGRATION_URL: 'postgres://migrator@db.example.test:5432/neburyx', DATABASE_APP_ROLE: 'neburyx_app' };
const EE_FOLDER = '/not/read/ee-migrations';
const extension: ProfileExtension = { name: 'test', routeGroups: [], migrationsDirectory: EE_FOLDER };

function configFile(name: string, ai?: { preview: boolean }): string {
  const path = join(folder, name);
  writeFileSync(path, stringify({ sources: [], ...(ai === undefined ? {} : { ai }) }));
  return path;
}

async function run(env: Record<string, string>) {
  const out: string[] = [];
  const err: string[] = [];
  let loaded = 0;
  const code = await runMigrateCommand({ ...DATABASE, ...env }, { stdout: { write: (text) => out.push(text) }, stderr: { write: (text) => err.push(text) }, directory: folder, extensionLoader: { load: async () => (loaded++, extension) } });
  return { code, err: err.join(''), loaded };
}

describe('the migrate command and a mode this build cannot serve', () => {
  it.each(['sso', 'user_based'])('stops for %s as the start does, applying nothing', async (mode) => {
    const path = join(folder, `${mode}.yaml`);
    writeFileSync(path, stringify({ auth: { mode }, sources: [] }));
    const result = await run({ NEBURYX_CONFIG: path });
    expect([result.code, result.err]).toEqual([1, 'invalid configuration: auth.mode is set but this build has no sign-in code\n']);
    expect(applied.calls).toEqual([]);
  });
});

describe('the migrate command and the AI extension', () => {
  it('stops as the start does when the agent\'s switch is on in a build without the agent\'s code, applying nothing', async () => {
    const err: string[] = [];
    const code = await runMigrateCommand({ ...DATABASE, NEBURYX_AGENT_ENABLED: 'on' }, { stdout: { write: () => undefined }, stderr: { write: (text) => err.push(text) }, directory: folder });
    expect([code, err.join('')]).toEqual([1, `${AGENT_NOT_IN_BUILD_MESSAGE}\n`]);
    expect(applied.calls).toEqual([]);
  });

  it('applies the extension migrations with a provider key alone, as the application would load the extension', async () => {
    const result = await run({ NEBURYX_ASK_API_KEY: 'not-a-real-key' });
    expect(result.code).toBe(0);
    expect(applied.calls).toEqual([{ eeDirectory: EE_FOLDER }]);
  });

  it('applies the migrations of an extension that declares a command exactly as before, and never runs the command', async () => {
    const run = vi.fn();
    const withCommand: ProfileExtension = { ...extension, commands: [{ name: 'hello', usage: 'usage: neburyx hello', run }] };
    const code = await runMigrateCommand({ ...DATABASE, NEBURYX_ASK_API_KEY: 'not-a-real-key' }, { stdout: { write: () => undefined }, stderr: { write: () => undefined }, directory: folder, extensionLoader: { load: async () => withCommand } });
    expect([code, applied.calls]).toEqual([0, [{ eeDirectory: EE_FOLDER }]]);
    expect(run).not.toHaveBeenCalled();
  });

  it('applies none with no provider or with all three features off, and applies them for the assistant alone', async () => {
    expect((await run({ NEBURYX_AGENT_ENABLED: 'off' })).loaded).toBe(0);
    expect((await run({ NEBURYX_ASK_API_KEY: 'k', NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off', NEBURYX_ASSISTANT_ENABLED: 'off', NEBURYX_AGENT_ENABLED: 'off' })).loaded).toBe(0);
    expect(applied.calls).toEqual([{}, {}]);
    expect((await run({ NEBURYX_ASK_API_KEY: 'k', NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'off' })).loaded).toBe(1);
    expect(applied.calls).toEqual([{}, {}, { eeDirectory: EE_FOLDER }]);
  });

  it('applies the extension migrations when either evidence setting is present, even with the agent off and no provider, and none when both are empty', async () => {
    expect((await run({ NEBURYX_AGENT_ENABLED: 'off', NEBURYX_EVIDENCE_STORE_DIR: '/var/packs' })).loaded).toBe(1);
    expect((await run({ NEBURYX_AGENT_ENABLED: 'off', NEBURYX_EVIDENCE_SIGNING_KEY_FILE: '/run/key.pem' })).loaded).toBe(1);
    expect(applied.calls.slice(-2)).toEqual([{ eeDirectory: EE_FOLDER }, { eeDirectory: EE_FOLDER }]);
    expect((await run({ NEBURYX_AGENT_ENABLED: 'off', NEBURYX_EVIDENCE_STORE_DIR: '', NEBURYX_EVIDENCE_SIGNING_KEY_FILE: '' })).loaded).toBe(0);
  });

  it('applies the extension migrations as before with the old switch on, key or no key', async () => {
    const config = configFile('on.yaml', { preview: true });
    await run({ NEBURYX_CONFIG: config, NEBURYX_PROFILE: 'enterprise' });
    await run({ NEBURYX_CONFIG: config, NEBURYX_PROFILE: 'enterprise', NEBURYX_ASK_API_KEY: 'k' });
    expect(applied.calls).toEqual([{ eeDirectory: EE_FOLDER }, { eeDirectory: EE_FOLDER }]);
  });

  it('refuses half of the old switch as before, and a bad flag with a provider, naming the setting and never the value', async () => {
    expect((await run({ NEBURYX_PROFILE: 'enterprise' })).code).toBe(1);
    const bad = await run({ NEBURYX_ASK_API_KEY: 'k', NEBURYX_ASK_ENABLED: 'SENTINEL-FLAG' });
    expect([bad.code, bad.err]).toEqual([1, 'invalid configuration: NEBURYX_ASK_ENABLED must be on or off\n']);
    expect(applied.calls).toEqual([]);
  });
});
