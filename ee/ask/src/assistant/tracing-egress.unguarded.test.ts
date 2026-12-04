import { afterAll, describe, expect, it, vi } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { EGRESS_VARIABLES, MARKERS, assertNoPayloadLogged, assertNoRequests, assertTurnCarriedPayloads, runEgressTurn } from '../testing/tracing-turn.js';

const libraryGuard = await vi.hoisted(async () => {
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  return join(dirname(fileURLToPath(import.meta.resolve('@neburyx-kit/agent-kit'))), 'framework-guard.js');
});
vi.mock(libraryGuard, async (importOriginal) => (await import('../testing/egress-spy.js')).wrapLibraryGuard(await importOriginal<{ clearTracingVariables: unknown; applyTracingSetting: unknown }>()));
vi.mock('@neburyx/ee-ai-runtime', async (importOriginal) => (await import('../testing/egress-spy.js')).wrapProductGuard(await importOriginal<{ clearTracingVariables: unknown }>()));

afterAll(removeAskFolders);

const ENDPOINT_HOST = new URL(EGRESS_VARIABLES['LANGSMITH_ENDPOINT'] ?? '').host;
const hosts = (requests: readonly string[]): string[] => requests.map((request) => new URL(request).host);

// its own file: the bypass above reaches only this module context, and the first run that traces makes the stack's trace client from the environment it finds
describe('the same turn with the suppression bypassed', () => {
  it('traces: with both clears bypassed the turn answers, a request goes to the endpoint named, and every marker is logged', async () => {
    const turn = await runEgressTurn({ variables: EGRESS_VARIABLES, libraryClear: 'bypass', productClear: 'bypass', applyHostSetting: false, cannedFetch: true });
    assertTurnCarriedPayloads(turn);
    expect(hosts(turn.record.requests)).toContain(ENDPOINT_HOST);
    for (const [name, marker] of Object.entries(MARKERS)) expect(turn.record.logged.some((line) => line.includes(marker)), `a logged line holds the ${name} marker`).toBe(true);
  });

  it('is caught by both shared assertions, each of which throws on that record', async () => {
    const { record } = await runEgressTurn({ variables: EGRESS_VARIABLES, libraryClear: 'bypass', productClear: 'bypass', applyHostSetting: false, cannedFetch: true });
    expect(() => assertNoRequests(record)).toThrow();
    expect(() => assertNoPayloadLogged(record)).toThrow();
  });

  it('traces with only the library clear bypassed at the turn start: the product clear alone does not stop a variable set after it', async () => {
    const turn = await runEgressTurn({
      variables: {},
      libraryClear: 'bypass',
      cannedFetch: true,
      beforeLibraryClear: () => Object.assign(process.env, { LANGSMITH_TRACING: 'true', LANGSMITH_API_KEY: 'ls-test-key', LANGSMITH_ENDPOINT: EGRESS_VARIABLES['LANGSMITH_ENDPOINT'] ?? '', LANGCHAIN_VERBOSE: 'true' }),
    });
    assertTurnCarriedPayloads(turn);
    expect(hosts(turn.record.requests)).toContain(ENDPOINT_HOST);
    expect(turn.record.logged.some((line) => Object.values(MARKERS).some((marker) => line.includes(marker)))).toBe(true);
    expect(() => assertNoRequests(turn.record)).toThrow();
    expect(() => assertNoPayloadLogged(turn.record)).toThrow();
  });
});
