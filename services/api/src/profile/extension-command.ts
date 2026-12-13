import type { ExtensionCommandIo, ExtensionCommandTerminal } from '@neburyx/contracts';
import { databaseMessage } from '../database-errors.js';
import { openCommandDeployment, type OpenCommandDeployment } from './command-deployment.js';
import { CommandPromptClosedError } from './command-terminal.js';
import { EXTENSION_LOAD_FAILED_MESSAGE, type ExtensionLoader } from './extension.js';

/** The words the command line itself answers to; an extension cannot take one. */
const BUILT_IN_COMMANDS: ReadonlySet<string> = new Set(['api', 'migrate', 'test-source', 'source', 'init']);

const FAILURE = 1;

export const EXTENSION_COMMAND_NAME_TAKEN_MESSAGE = 'the enterprise code declares a command with the name of a built-in command';

export interface ExtensionCommandDependencies {
  /** The terminal of the process, when it has one. */
  readonly terminal?: ExtensionCommandTerminal | undefined;
  /** How an installation is opened for a command that asks for it; the shipped way unless a test names its own. */
  readonly openDeployment?: OpenCommandDeployment;
}

/**
 * Runs the command of the registered extension that the first argument names, with the rest of the arguments, and returns its exit code; undefined when there is no extension, it declares no such command or the word is a built-in one.
 * It loads the registered extension, and, for a command that declares it needs the installation, opens the configuration and the application database; a source is never opened.
 */
export async function runExtensionCommand(args: readonly string[], env: Readonly<Record<string, string | undefined>>, io: ExtensionCommandIo, loader: ExtensionLoader | undefined, dependencies: ExtensionCommandDependencies = {}): Promise<number | undefined> {
  const [word, ...rest] = args;
  if (loader === undefined || word === undefined || BUILT_IN_COMMANDS.has(word)) return undefined;
  let extension;
  try {
    extension = await loader.load();
  } catch {
    io.stderr.write(`${EXTENSION_LOAD_FAILED_MESSAGE}\n`);
    return 2;
  }
  const commands = extension.commands ?? [];
  if (commands.some((command) => BUILT_IN_COMMANDS.has(command.name))) {
    io.stderr.write(`${EXTENSION_COMMAND_NAME_TAKEN_MESSAGE}\n`);
    return 2;
  }
  const command = commands.find((candidate) => candidate.name === word);
  if (command === undefined) return undefined;
  if (command.needsDeployment !== true) return command.run(rest, env, io);
  const opened = await (dependencies.openDeployment ?? openCommandDeployment)(env, extension, dependencies.terminal);
  if ('refusal' in opened) {
    io.stderr.write(`${opened.refusal}\n`);
    return FAILURE;
  }
  try {
    return await command.run(rest, env, io, opened.deployment);
  } catch (error) {
    // the error of a command may carry the address of the database or what a person typed, so only a fixed sentence is printed
    io.stderr.write(error instanceof CommandPromptClosedError ? `${error.message}\n` : (databaseMessage(error) ?? 'the command failed\n'));
    return FAILURE;
  } finally {
    await opened.close();
  }
}
