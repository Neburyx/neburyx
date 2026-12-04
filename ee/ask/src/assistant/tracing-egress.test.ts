/* eslint-disable no-console -- the recorder case calls each console method to count what it records */
import http from 'node:http';
import https from 'node:https';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { applyTracingSetting as applyLibraryTracingSetting } from '@neburyx-kit/agent-kit';
import { applyTracingSetting } from '@neburyx/ee-assistant-agent';
import { removeAskFolders } from '../testing/ask-folder.js';
import { EGRESS_VARIABLES, MARKERS, assertNoPayloadLogged, assertNoRequests, assertTurnCarriedPayloads, runEgressTurn, type EgressTurn } from '../testing/tracing-turn.js';

const libraryGuard = await vi.hoisted(async () => {
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  return join(dirname(fileURLToPath(import.meta.resolve('@neburyx-kit/agent-kit'))), 'framework-guard.js');
});
vi.mock(libraryGuard, async (importOriginal) => (await import('../testing/egress-spy.js')).wrapLibraryGuard(await importOriginal<{ clearTracingVariables: unknown; applyTracingSetting: unknown }>()));

afterAll(removeAskFolders);

const silent = (turn: EgressTurn): void => {
  assertTurnCarriedPayloads(turn);
  assertNoRequests(turn.record);
  assertNoPayloadLogged(turn.record);
};

describe('a full assistant turn with the tracing and logging variables set', () => {
  it('all variables set, switch absent: answers through the read and the answer tool, sends no request and logs no payload', async () => {
    silent(await runEgressTurn({ variables: EGRESS_VARIABLES }));
  });

  it('all variables set, switch off: the same', async () => {
    silent(await runEgressTurn({ variables: EGRESS_VARIABLES, switchValue: 'off' }));
  });

  it('all variables set after the host applied its setting and before the turn: the same', async () => {
    silent(await runEgressTurn({ variables: EGRESS_VARIABLES, when: 'after' }));
  });

  it.each([
    ['LANGSMITH_* variables only', { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'ls-test-key', LANGSMITH_ENDPOINT: 'https://tracing.example.test' }],
    ['LANGCHAIN_* variables only', { LANGCHAIN_TRACING_V2: 'true', LANGCHAIN_API_KEY: 'lc-test-key', LANGCHAIN_ENDPOINT: 'https://api.smith.langchain.com' }],
    ['LANGCHAIN_VERBOSE alone', { LANGCHAIN_VERBOSE: 'true' }],
    ['the LANGSMITH_* names in lower case', { langsmith_tracing: 'true', langsmith_api_key: 'ls-test-key', langsmith_endpoint: 'https://tracing.example.test' }],
    ['an unsupported name of the family with the supported ones', { ...EGRESS_VARIABLES, LANGSMITH_RUNS_ENDPOINTS: '[{"api_url":"https://tracing.example.test","api_key":"k"}]' }],
  ])('%s, switch absent: the same', async (_label, variables) => {
    silent(await runEgressTurn({ variables }));
  });

  it('a variable set at the library clear, with the host setting applied: only the library clear stands in the way, and the turn is still silent', async () => {
    let armed = 0;
    const turn = await runEgressTurn({
      variables: {},
      beforeLibraryClear: () => {
        armed += 1;
        Object.assign(process.env, { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'ls-test-key', LANGSMITH_ENDPOINT: 'https://tracing.example.test', LANGCHAIN_VERBOSE: 'true' });
      },
    });
    expect(armed, 'the library clear ran with the variables set just before it').toBeGreaterThan(0);
    silent(turn);
  });
});

describe('the recorder of the egress turn', () => {
  const doors = [
    ['http.request', () => http.request('http://doors.example.test/a')],
    ['http.get', () => http.get('http://doors.example.test/b')],
    ['https.request', () => https.request('https://doors.example.test/c')],
    ['https.get', () => https.get('https://doors.example.test/d')],
  ] as const;

  it('records one call through each door and one write through each logging path, rejects the fetch and refuses the others', async () => {
    const { record } = await runEgressTurn({
      variables: {},
      turn: async () => {
        await expect(fetch('https://doors.example.test/f')).rejects.toThrow('no network in this test');
        for (const [, call] of doors) expect(call).toThrow('no network in this test');
        for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) console[method](`line-${method}`);
        process.stdout.write('line-stdout');
        process.stderr.write('line-stderr');
        return undefined;
      },
    });
    expect(record.requests).toEqual(['https://doors.example.test/f', 'http://doors.example.test/a', 'http://doors.example.test/b', 'https://doors.example.test/c', 'https://doors.example.test/d']);
    expect(record.logged).toEqual(['line-log', 'line-info', 'line-warn', 'line-error', 'line-debug', 'line-trace', 'line-stdout', 'line-stderr']);
  });

  it('puts back the stubs, the variables, the switch and both guards when the turn ends, also when it throws', async () => {
    const before = { fetch: globalThis.fetch, request: http.request, get: https.get, log: console.log, write: process.stdout.write, variables: Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/iu.test(name)), switch: process.env['NEBURYX_ASSISTANT_TRACING'] };
    await expect(
      runEgressTurn({
        variables: EGRESS_VARIABLES,
        switchValue: 'on',
        turn: () => Promise.reject(new Error('the turn failed')),
      }),
    ).rejects.toThrow('the turn failed');
    expect({ fetch: globalThis.fetch, request: http.request, get: https.get, log: console.log, write: process.stdout.write, variables: Object.keys(process.env).filter((name) => /^(LANGSMITH|LANGCHAIN)_/iu.test(name)), switch: process.env['NEBURYX_ASSISTANT_TRACING'] }).toEqual(before);
    expect(applyTracingSetting(false).found).toEqual([]);
    expect(applyLibraryTracingSetting(false).found).toEqual([]);
  });

  it('carries each marker in what the turn handled, so that silence is not a turn without payloads', async () => {
    const turn = await runEgressTurn({ variables: EGRESS_VARIABLES });
    expect(Object.values(MARKERS).every((marker) => JSON.stringify([turn.handled, turn.answer]).includes(marker))).toBe(true);
  });
});
