import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { CommandPromptClosedError, commandTerminalOf } from './command-terminal.js';

function streams(inputIsTerminal = true, outputIsTerminal = true) {
  const raw: boolean[] = [];
  const input = Object.assign(new PassThrough(), { isTTY: inputIsTerminal, setRawMode: (on: boolean) => void raw.push(on) });
  let shown = '';
  const output = Object.assign(new PassThrough(), { isTTY: outputIsTerminal });
  output.on('data', (chunk: Buffer) => (shown += chunk.toString()));
  return { input, output, raw, shown: () => shown };
}

const terminalOf = (run: ReturnType<typeof streams>) => {
  const terminal = commandTerminalOf(run.input, run.output);
  if (terminal === undefined) throw new Error('no terminal');
  return terminal;
};

describe('the terminal of a command', () => {
  it.each([
    ['the input', false, true],
    ['the output', true, false],
    ['neither stream', false, false],
  ])('is absent when %s is not one', (_what, input, output) => {
    const run = streams(input, output);
    expect(commandTerminalOf(run.input, run.output)).toBeUndefined();
  });

  it('asks a question and answers what was typed, leaving raw mode off', async () => {
    const run = streams();
    const answer = terminalOf(run).ask('Name: ');
    run.input.write('Ada\r');
    expect(await answer).toBe('Ada');
    expect(run.shown()).toContain('Name: ');
    expect(run.shown()).toContain('Ada');
    expect(run.raw.at(-1)).toBe(false);
  });

  it('returns a secret that is shown nowhere, edited as typed, and can ask again', async () => {
    const run = streams();
    const terminal = terminalOf(run);
    const first = terminal.askSecret('Password: ');
    run.input.write('hunter22X\u007f\r');
    expect(await first).toBe('hunter22');
    const second = terminal.askSecret('Again: ');
    run.input.write('hunter22\r');
    expect(await second).toBe('hunter22');
    expect(run.shown()).toBe('Password: \nAgain: \n');
    expect(run.raw.at(-1)).toBe(false);
  });

  it.each([
    ['the end of input', (input: PassThrough) => void input.end('half')],
    ['control-D on an empty line', (input: PassThrough) => void input.write('\u0004')],
    ['an interrupt', (input: PassThrough) => void input.write('half\u0003')],
  ])('fails a secret prompt at %s, with the terminal restored and nothing shown', async (_what, stop) => {
    const run = streams();
    const answer = terminalOf(run).askSecret('Password: ');
    stop(run.input);
    await expect(answer).rejects.toBeInstanceOf(CommandPromptClosedError);
    expect(run.shown()).toBe('Password: \n');
    expect(run.raw.at(-1)).toBe(false);
  });

  it('fails at once when the input has already ended', async () => {
    const run = streams();
    run.input.resume();
    run.input.end();
    await new Promise((resolve) => run.input.once('end', resolve));
    await expect(terminalOf(run).ask('Name: ')).rejects.toBeInstanceOf(CommandPromptClosedError);
  });
});
