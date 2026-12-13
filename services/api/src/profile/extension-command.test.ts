import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionCommand, ExtensionCommandDeployment, ProfileExtension } from '@neburyx/contracts';
import pino from 'pino';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';
import { openCommandDeployment, type OpenCommandDeployment } from './command-deployment.js';
import { CommandPromptClosedError } from './command-terminal.js';
import { EXTENSION_COMMAND_NAME_TAKEN_MESSAGE, runExtensionCommand } from './extension-command.js';
import { EXTENSION_LOAD_FAILED_MESSAGE, IDENTITY_LOAD_FAILED_MESSAGE, loadProfileExtension } from './extension.js';
import { authBlockOf } from '../testing/sign-in-mapping.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const streams = () => {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { stdout: { write: (text: string) => out.push(text) }, stderr: { write: (text: string) => err.push(text) } }, out, err };
};
const commandsOf = (...commands: ExtensionCommand[]): ProfileExtension => ({ name: 'test', routeGroups: [], commands });
const loaderOf = (extension: ProfileExtension) => ({ load: () => Promise.resolve(extension) });
const hello = (run: ExtensionCommand['run']): ExtensionCommand => ({ name: 'hello', usage: 'usage: neburyx hello', run });

describe('the command of an extension', () => {
  it('runs the command the first argument names with the rest, the environment and the streams, and answers its exit code', async () => {
    const run = vi.fn<ExtensionCommand['run']>().mockResolvedValue(7);
    const { io } = streams();
    const env = { A: 'b' };
    expect(await runExtensionCommand(['hello', 'one', '--two'], env, io, loaderOf(commandsOf(hello(run))))).toBe(7);
    expect(run).toHaveBeenCalledWith(['one', '--two'], env, io);
  });

  it.each([
    ['no extension is registered', undefined, ['hello']],
    ['the extension declares no command', loaderOf({ name: 'test', routeGroups: [] }), ['hello']],
    ['no command has the name', loaderOf(commandsOf(hello(() => Promise.resolve(0)))), ['other']],
    ['there is no word', loaderOf(commandsOf(hello(() => Promise.resolve(0)))), []],
  ])('answers nothing, so the usage is printed, when %s', async (_name, loader, args) => {
    const { io } = streams();
    expect(await runExtensionCommand(args, {}, io, loader)).toBeUndefined();
  });

  it('never runs a command that takes the name of a built-in one, and says so', async () => {
    for (const name of ['api', 'migrate', 'test-source', 'source', 'init']) {
      const run = vi.fn<ExtensionCommand['run']>().mockResolvedValue(0);
      const { io, err } = streams();
      expect(await runExtensionCommand(['hello'], {}, io, loaderOf(commandsOf(hello(() => Promise.resolve(0)), { name, usage: 'x', run })))).toBe(2);
      expect(err.join('')).toBe(`${EXTENSION_COMMAND_NAME_TAKEN_MESSAGE}\n`);
      expect(await runExtensionCommand([name], {}, io, loaderOf(commandsOf({ name, usage: 'x', run })))).toBeUndefined();
      expect(run).not.toHaveBeenCalled();
    }
  });

  it('says the code could not be loaded when the loader fails, without the cause', async () => {
    const { io, err } = streams();
    const code = await runExtensionCommand(['hello'], {}, io, { load: () => Promise.reject(new Error('/secret/path')) });
    expect([code, err.join('')]).toEqual([2, `${EXTENSION_LOAD_FAILED_MESSAGE}\n`]);
  });
});

describe('the commands of the sign-in code', () => {
  const identity = (run: ExtensionCommand['run']): ProfileExtension => commandsOf({ name: 'invite', usage: 'x', run });
  const both = (loadIdentity: () => Promise<ProfileExtension>) => ({ ...loaderOf(commandsOf(hello(() => Promise.resolve(3)))), loadIdentity });

  it('are found when the rest declares no command of the name', async () => {
    const { io } = streams();
    expect(await runExtensionCommand(['invite'], {}, io, both(async () => identity(() => Promise.resolve(5))))).toBe(5);
    expect(await runExtensionCommand(['other'], {}, io, both(async () => identity(() => Promise.resolve(5))))).toBeUndefined();
  });

  it('leave the sign-in code unloaded for a command the rest declares, and say a failed load without its cause', async () => {
    const load = vi.fn(() => Promise.reject(new Error('/synthetic/path')));
    const { io, err } = streams();
    expect(await runExtensionCommand(['hello'], {}, io, both(load))).toBe(3);
    expect(load).not.toHaveBeenCalled();
    expect(await runExtensionCommand(['invite'], {}, io, both(load))).toBe(2);
    expect(err.join('')).toBe(`${IDENTITY_LOAD_FAILED_MESSAGE}\n`);
  });
});

describe('an extension that declares commands, where the application loads it', () => {
  const never = hello(() => Promise.reject(new Error('the command was run')));

  it('loads and validates as before, and the command is not run', async () => {
    const loaded = await loadProfileExtension(loaderOf(commandsOf(never)));
    expect(loaded.ok).toBe(true);
  });

  it('starts the application with its routes as before, and the command is not run', async () => {
    const run = vi.fn<ExtensionCommand['run']>();
    const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store: memoryAppStore(), extension: commandsOf(hello(run)), previewOn: true });
    expect((await app.inject({ url: '/v1/ai/status' })).statusCode).toBe(200);
    expect(run).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('a command that declares it needs the installation', () => {
  const deployment = { identityMode: 'sso' } as ExtensionCommandDeployment;
  const needing = (run: ExtensionCommand['run']): ProfileExtension => commandsOf({ ...hello(run), needsDeployment: true });
  const opening = () => {
    const close = vi.fn(() => Promise.resolve());
    const openDeployment = vi.fn<OpenCommandDeployment>(() => Promise.resolve({ deployment, close }));
    return { close, openDeployment };
  };

  it('is given it, answers its own exit code and has it closed afterwards', async () => {
    const run = vi.fn<ExtensionCommand['run']>().mockResolvedValue(7);
    const { close, openDeployment } = opening();
    const extension = needing(run);
    const terminal = { ask: vi.fn(), askSecret: vi.fn() };
    const { io } = streams();
    const env = { A: 'b' };
    const loader = loaderOf(extension);
    expect(await runExtensionCommand(['hello', 'x'], env, io, loader, { openDeployment, terminal })).toBe(7);
    expect(openDeployment).toHaveBeenCalledWith(env, loader, terminal);
    expect(run).toHaveBeenCalledWith(['x'], env, io, deployment);
    expect(close).toHaveBeenCalledOnce();
  });

  it('opens nothing for a command that declares nothing, which is given no installation', async () => {
    const run = vi.fn<ExtensionCommand['run']>().mockResolvedValue(0);
    const { openDeployment } = opening();
    const { io } = streams();
    await runExtensionCommand(['hello'], {}, io, loaderOf(commandsOf(hello(run))), { openDeployment });
    expect(openDeployment).not.toHaveBeenCalled();
    expect(run.mock.calls[0]).toHaveLength(3);
  });

  it.each([
    ['an error that holds an address and a password', new Error('connect postgres://app:secret-word@db.example.test/neburyx'), 'the command failed\n'],
    ['a connection that dropped', Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:5432'), { code: 'ECONNREFUSED' }), 'the database could not be reached\n'],
    ['a prompt that was interrupted', new CommandPromptClosedError(), 'the input was closed before an answer was given\n'],
  ])('prints one fixed sentence for %s, and closes', async (_what, error, sentence) => {
    const { close, openDeployment } = opening();
    const { io, out, err } = streams();
    const code = await runExtensionCommand(['hello'], {}, io, loaderOf(needing(() => Promise.reject(error))), { openDeployment });
    expect([code, out.join(''), err.join('')]).toEqual([1, '', sentence]);
    expect(close).toHaveBeenCalledOnce();
  });

  const mappingFile = (name: string, text: string): string => {
    const path = join(webRoot, name);
    writeFileSync(path, text);
    return path;
  };
  const UNREACHABLE = 'postgres://app:secret-word@127.0.0.1:1/neburyx';

  it.each([
    ['no database is named', {}, 'invalid configuration: DATABASE_URL'],
    ['the audit write limit is not a number', { DATABASE_URL: UNREACHABLE, NEBURYX_AUDIT_WRITE_TIMEOUT_MS: 'soon' }, 'invalid configuration: NEBURYX_AUDIT_WRITE_TIMEOUT_MS'],
    ['no mapping file is named', { DATABASE_URL: UNREACHABLE }, 'this command needs NEBURYX_CONFIG, the path of the mapping file'],
    ['the mapping file is invalid', { DATABASE_URL: UNREACHABLE, NEBURYX_CONFIG: 'invalid' }, 'the mapping file could not be loaded; neburyx test-source shows why'],
    ['the database cannot be reached', { DATABASE_URL: UNREACHABLE, NEBURYX_CONFIG: 'valid' }, 'the database could not be reached'],
    ['the build has no sign-in code for the mode', { DATABASE_URL: UNREACHABLE, NEBURYX_CONFIG: 'sso' }, 'invalid configuration: auth.mode is set but this build has no sign-in code'],
  ])('does not run when %s, and says so in one sentence with no address or password', async (_what, env: Record<string, string>, sentence) => {
    const files: Record<string, string> = { invalid: mappingFile('invalid.yaml', 'sources: 3\n'), valid: mappingFile('valid.yaml', 'sources: []\n'), sso: mappingFile('sso.yaml', `auth: ${JSON.stringify(authBlockOf('sso'))}\nsources: []\n`) };
    const run = vi.fn<ExtensionCommand['run']>();
    const { io, out, err } = streams();
    const named = env['NEBURYX_CONFIG'] === undefined ? env : { ...env, NEBURYX_CONFIG: files[env['NEBURYX_CONFIG']] };
    const code = await runExtensionCommand(['hello'], named, io, loaderOf(needing(run)), { openDeployment: openCommandDeployment });
    expect([code, out.join(''), err.join('')]).toEqual([1, '', `${sentence}\n`]);
    expect(run).not.toHaveBeenCalled();
  });
});
