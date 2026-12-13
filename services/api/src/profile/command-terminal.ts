import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import type { ExtensionCommandTerminal } from '@neburyx/contracts';

export class CommandPromptClosedError extends Error {
  constructor() {
    super('the input was closed before an answer was given');
  }
}

export type TerminalInput = NodeJS.ReadableStream & { readonly isTTY?: boolean; readonly readableEnded?: boolean };
export type TerminalOutput = NodeJS.WritableStream & { readonly isTTY?: boolean };

/**
 * The terminal of a command, or nothing when the input or the output is not one.
 * A secret is edited by the same line reader as any answer, which is given a stream that keeps nothing to echo to.
 */
export function commandTerminalOf(input: TerminalInput, output: TerminalOutput): ExtensionCommandTerminal | undefined {
  if (input.isTTY !== true || output.isTTY !== true) return undefined;

  const readLine = (echo: NodeJS.WritableStream, prompt: string): Promise<string> =>
    new Promise((resolve, reject) => {
      if (input.readableEnded === true) {
        reject(new CommandPromptClosedError());
        return;
      }
      // closing the reader takes the terminal out of raw mode, on an answer, the end of input and an interrupt alike
      const reader = createInterface({ input, output: echo, terminal: true, historySize: 0 });
      const closed = (): void => {
        input.off('end', closed);
        reject(new CommandPromptClosedError());
      };
      reader.once('close', closed);
      reader.once('SIGINT', () => reader.close());
      // at the end of input the reader hands over what was half typed as a line: ahead of that, the prompt has already failed
      input.prependListener('end', closed);
      reader.once('line', (answer) => {
        input.off('end', closed);
        reader.off('close', closed);
        reader.close();
        resolve(answer);
      });
      reader.setPrompt(prompt);
      reader.prompt();
    });

  return {
    ask: (question) => readLine(output, question),
    askSecret: async (question) => {
      output.write(question);
      try {
        return await readLine(new Writable({ write: (_chunk, _encoding, done) => done() }), '');
      } finally {
        // the line the person ended was not echoed, so the next output starts on its own line
        output.write('\n');
      }
    },
  };
}
