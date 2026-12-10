import { rmSync } from 'node:fs';
import type { ExtensionCommand, ProfileExtension } from '@neburyx/contracts';
import pino from 'pino';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';
import { EXTENSION_COMMAND_NAME_TAKEN_MESSAGE, runExtensionCommand } from './extension-command.js';
import { EXTENSION_LOAD_FAILED_MESSAGE, loadProfileExtension } from './extension.js';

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
