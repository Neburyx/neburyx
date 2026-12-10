import type { ExtensionCommandIo } from '@neburyx/contracts';
import { EXTENSION_LOAD_FAILED_MESSAGE, type ExtensionLoader } from './extension.js';

/** The words the command line itself answers to; an extension cannot take one. */
const BUILT_IN_COMMANDS: ReadonlySet<string> = new Set(['api', 'migrate', 'test-source', 'source', 'init']);

export const EXTENSION_COMMAND_NAME_TAKEN_MESSAGE = 'the enterprise code declares a command with the name of a built-in command';

/**
 * Runs the command of the registered extension that the first argument names, with the rest of the arguments, and returns its exit code; undefined when there is no extension, it declares no such command or the word is a built-in one.
 * It loads the one registered extension and nothing else: no configuration is read and no database or source is opened.
 */
export async function runExtensionCommand(args: readonly string[], env: Readonly<Record<string, string | undefined>>, io: ExtensionCommandIo, loader: ExtensionLoader | undefined): Promise<number | undefined> {
  const [word, ...rest] = args;
  if (loader === undefined || word === undefined || BUILT_IN_COMMANDS.has(word)) return undefined;
  let commands;
  try {
    commands = (await loader.load()).commands ?? [];
  } catch {
    io.stderr.write(`${EXTENSION_LOAD_FAILED_MESSAGE}\n`);
    return 2;
  }
  if (commands.some((command) => BUILT_IN_COMMANDS.has(command.name))) {
    io.stderr.write(`${EXTENSION_COMMAND_NAME_TAKEN_MESSAGE}\n`);
    return 2;
  }
  const command = commands.find((candidate) => candidate.name === word);
  return command === undefined ? undefined : command.run(rest, env, io);
}
