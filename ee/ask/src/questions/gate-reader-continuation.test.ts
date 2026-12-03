import { createHmac } from 'node:crypto';
import { ASK_CONTINUE_LIFETIME_MS, type AskRun, type AskRunInput } from '@neburyx/contracts';
import { createGateReader, type GateOperation } from '@neburyx/ee-ai-runtime';
import { describe, expect, it } from 'vitest';
import { issueContinueToken, verifyContinueToken, type ContinueBinding } from './continue-token.js';

/** The host seam of a continuation: the existing signed token of Ask, verified by the host for the operation, version and parameters the reader is asked, with the real signer and verifier. */
const sign = (text: string): string => createHmac('sha256', 'a-key').update(text).digest('hex');
const NOW = 1_800_000_000_000;
const VERSION = '1.0.0';
const ref = { entityType: 'Item', stableId: 'a-1' };
const heavy: AskRun = { status: 'ok', result: { templateId: 'linked-entities', result: { status: 'heavy' } } as never };
const done: AskRun = { status: 'ok', result: { templateId: 'linked-entities', result: { status: 'ok' } } as never };

const operation: GateOperation = {
  descriptor: { name: 'linked', version: VERSION, parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false } },
  bound: { kind: 'single' },
  resumable: true,
  bind: (parameters) => ({ kind: 'run', input: { templateId: 'linked-entities', params: parameters } }),
  project: () => ({ elements: [] }),
};

const bindingOf = (name: string, version: string, parameters: Readonly<Record<string, unknown>>, mask: boolean): ContinueBinding => ({ principalId: 'p-1', sourceId: 'demo', intent: name, definition: `${name}@${version}`, entities: Object.fromEntries(Object.entries(parameters).map(([key, value]) => [key, String(value)])), mask });

function host(mask: boolean, now: number) {
  const runs: { input: AskRunInput; continuing: boolean }[] = [];
  const gate = {
    sourceReadable: () => Promise.resolve(),
    runner: () => ({
      run: (input: AskRunInput, options?: { continue?: boolean }) => {
        runs.push({ input, continuing: options?.continue === true });
        return Promise.resolve(options?.continue === true ? done : heavy);
      },
    }),
  };
  const reader = createGateReader({
    gate,
    binding: { sourceId: 'demo', mask },
    operations: [operation],
    continuation: { verify: (token, name, version, parameters) => verifyContinueToken(sign, token, bindingOf(name, version, parameters, mask), now) },
  });
  return { reader, runs };
}

describe('a heavy run continued through the reader with the token of Ask', () => {
  const signal = new AbortController().signal;
  const params = { id: 'A-1' };
  const token = issueContinueToken(sign, bindingOf('linked', VERSION, params, false), NOW);

  it('stops as heavy on the first read, and continues once, with continue, on a token the host verifies', async () => {
    const { reader, runs } = host(false, NOW + 1);
    expect(await reader.read({ operation: 'linked', parameters: params }, signal)).toMatchObject({ status: 'partial', notRead: [{ code: 'heavy' }] });
    expect((await reader.read({ operation: 'linked', parameters: params, continuation: token }, signal)).status).toBe('ok');
    expect(runs.map((run) => run.continuing)).toEqual([false, true]);
  });

  it.each([
    ['an expired token', NOW + ASK_CONTINUE_LIFETIME_MS + 1, false, params, `${token}`],
    ['a tampered token', NOW + 1, false, params, `${token.slice(0, -1)}0`],
    ['a token for other parameters', NOW + 1, false, { id: 'A-2' }, token],
    ['a token for the other mask', NOW + 1, true, params, token],
    ['a token for another version of the operation', NOW + 1, false, params, issueContinueToken(sign, bindingOf('linked', '2.0.0', params, false), NOW)],
    ['a token for another operation', NOW + 1, false, params, issueContinueToken(sign, bindingOf('other', VERSION, params, false), NOW)],
  ])('refuses %s, and the gate is never called', async (_name, now, mask, parameters, given) => {
    const { reader, runs } = host(mask, now);
    expect(await reader.read({ operation: 'linked', parameters, continuation: given }, signal)).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(runs).toEqual([]);
  });
});
