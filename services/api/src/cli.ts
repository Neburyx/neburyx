import { fileURLToPath } from 'node:url';
import { parseCommand, USAGE } from './commands.js';
import { runMigrateCommand } from './migrate/command.js';
import { createInterface } from 'node:readline/promises';
import { runSourceRebindCommand } from './source-rebind/command.js';
import { runInitCommand } from './init/command.js';
import { runTestSourceCommand } from './source-test/command.js';
import { runTypeRulesCommand } from './type-rules/command.js';
import { commandTerminalOf } from './profile/command-terminal.js';
import { runExtensionCommand } from './profile/extension-command.js';
import { registeredExtensionLoader } from './profile/extension.js';

const command = parseCommand(process.argv.slice(2));

if (command === 'migrate') {
  const code = await runMigrateCommand(process.env, {
    stdout: process.stdout,
    stderr: process.stderr,
    directory: fileURLToPath(new URL('../migrations', import.meta.url)),
  });
  process.exit(code);
}

if (command === 'test-source') {
  const code = await runTestSourceCommand(process.argv.slice(3), process.env, { stdout: process.stdout, stderr: process.stderr });
  process.exit(code);
}

if (command === 'init') {
  const code = await runInitCommand(process.argv.slice(3), process.env, { stdout: process.stdout, stderr: process.stderr });
  process.exit(code);
}

if (command === 'type-rules') {
  const code = await runTypeRulesCommand(process.argv.slice(3), process.env, { stdout: process.stdout, stderr: process.stderr });
  process.exit(code);
}

if (command === 'source') {
  const ask = process.stdin.isTTY
    ? async (question: string): Promise<string> => {
        const lines = createInterface({ input: process.stdin, output: process.stderr });
        try {
          return await lines.question(question);
        } finally {
          lines.close();
        }
      }
    : undefined;
  const code = await runSourceRebindCommand(process.argv.slice(3), process.env, { stdout: process.stdout, stderr: process.stderr, ...(ask === undefined ? {} : { ask }) });
  process.exit(code);
}

if (command === undefined) {
  const code = await runExtensionCommand(process.argv.slice(2), process.env, { stdout: process.stdout, stderr: process.stderr }, registeredExtensionLoader(), { terminal: commandTerminalOf(process.stdin, process.stdout) });
  if (code !== undefined) process.exit(code);
}

if (command === 'api') {
  await import('./main.js');
} else {
  process.stderr.write(USAGE);
  process.exit(2);
}
