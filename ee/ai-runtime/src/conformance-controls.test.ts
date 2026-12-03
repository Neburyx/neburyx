import { CONFORMANCE_CASES, CONFORMANCE_SCENARIOS, createFixtureModel, replyKey, type ConformanceRig, type ConformanceScenario, type FixtureReply } from '@neburyx-kit/llm-runtime/testing';
import type { ModelAnswer, TextModel } from '@neburyx-kit/llm-runtime';
import { describe, expect, it } from 'vitest';

/** The stock conformance cases come from the model runtime; these controls show that they still fail what the product's own cases failed: a model that is wrong in a known way. */
const REPLIES: Readonly<Record<ConformanceScenario, FixtureReply>> = {
  'ok-known-usage': { kind: 'ok', text: 'a plan', usage: { state: 'known', inputTokens: 12, outputTokens: 34 } },
  'ok-unknown-usage': { kind: 'ok', text: 'a plan' },
  refused: { kind: 'refused' },
  timeout: { kind: 'failed', code: 'timeout' },
  'rate-limited': { kind: 'failed', code: 'rate-limited' },
  rejected: { kind: 'failed', code: 'rejected' },
  'provider-error': { kind: 'failed', code: 'provider-error' },
  unreachable: { kind: 'failed', code: 'unreachable' },
  'bad-reply': { kind: 'failed', code: 'bad-reply' },
  truncated: { kind: 'failed', code: 'truncated' },
  'model-asks-for-a-tool': { kind: 'failed', code: 'bad-reply' },
};

function fixtureRig(overrides: Partial<Record<ConformanceScenario, FixtureReply>> = {}, wrap: (model: TextModel) => TextModel = (model) => model): ConformanceRig {
  let next: FixtureReply = REPLIES['ok-known-usage'];
  const fixture = createFixtureModel({ replies: { [replyKey('conformance', 1)]: () => next } });
  return {
    model: wrap(fixture),
    arrange(scenario) {
      next = overrides[scenario] ?? REPLIES[scenario];
    },
  };
}

async function failedCases(rig: ConformanceRig): Promise<string[]> {
  const failed: string[] = [];
  for (const conformanceCase of CONFORMANCE_CASES) {
    try {
      await conformanceCase.run(rig);
    } catch {
      failed.push(conformanceCase.name);
    }
  }
  return failed;
}

describe('the stock conformance cases', () => {
  it('cover every scenario, each once', () => {
    const names = CONFORMANCE_CASES.map((conformanceCase) => conformanceCase.name);
    for (const scenario of CONFORMANCE_SCENARIOS) expect(names).toContain(`scenario ${scenario}`);
    expect(new Set(names).size).toBe(names.length);
  });

  it.each(CONFORMANCE_CASES)('pass for a model that behaves: $name', async (conformanceCase) => {
    await conformanceCase.run(fixtureRig());
  });
});

describe('the stock conformance cases on a model that is wrong', () => {
  it('fail an unknown usage that is reported as zeros', async () => {
    const zeros = (model: TextModel): TextModel => ({
      complete: async (request, signal) => {
        const answer = await model.complete(request, signal);
        return answer.status === 'ok' && answer.usage.state === 'unknown' ? { ...answer, usage: { state: 'known', inputTokens: 0, outputTokens: 0 } } : answer;
      },
    });
    expect(await failedCases(fixtureRig({}, zeros))).toEqual(['scenario ok-unknown-usage']);
  });

  it('fail a failure that carries no usage at all, and pass one that carries a known usage', async () => {
    const without = (model: TextModel): TextModel => ({
      complete: async (request, signal) => {
        const answer = await model.complete(request, signal);
        if (answer.status !== 'failed') return answer;
        const { usage: _usage, ...rest } = answer;
        return rest;
      },
    });
    expect(await failedCases(fixtureRig({}, without))).toEqual(['scenario timeout', 'scenario rate-limited', 'scenario rejected', 'scenario provider-error', 'scenario unreachable', 'scenario bad-reply', 'scenario truncated', 'scenario model-asks-for-a-tool']);
    const known: FixtureReply = { kind: 'failed', code: 'truncated', usage: { state: 'known', inputTokens: 12, outputTokens: 256 } };
    expect(await failedCases(fixtureRig({ truncated: known }))).toEqual([]);
  });

  it('fail a failure whose usage is not whole non-negative counts', async () => {
    const odd: FixtureReply = { kind: 'failed', code: 'truncated', usage: { state: 'known', inputTokens: 1.5, outputTokens: 2 } };
    expect(await failedCases(fixtureRig({ truncated: odd }))).toEqual(['scenario truncated']);
  });

  it('pass a known usage with cache counts, and fail one whose cache count is not a whole non-negative number', async () => {
    const withCache: FixtureReply = { kind: 'ok', text: 'a plan', usage: { state: 'known', inputTokens: 12, outputTokens: 34, cacheReadTokens: 300, cacheWriteTokens: 40 } };
    expect(await failedCases(fixtureRig({ 'ok-known-usage': withCache }))).toEqual([]);
    const odd: FixtureReply = { kind: 'ok', text: 'a plan', usage: { state: 'known', inputTokens: 12, outputTokens: 34, cacheReadTokens: -1 } };
    expect(await failedCases(fixtureRig({ 'ok-known-usage': odd }))).toEqual(['scenario ok-known-usage']);
  });

  it('fail a tool request that is returned as text', async () => {
    const rig = fixtureRig({ 'model-asks-for-a-tool': { kind: 'ok', text: '{"tool_use":"run_query"}' } });
    expect(await failedCases(rig)).toEqual(['scenario model-asks-for-a-tool']);
  });

  it('fail an answer with no prompt record', async () => {
    const withoutRecord = (model: TextModel): TextModel => ({
      complete: async (request, signal) => {
        const { prompt: _prompt, ...rest } = await model.complete(request, signal);
        return rest as unknown as ModelAnswer;
      },
    });
    expect(await failedCases(fixtureRig({}, withoutRecord))).toEqual(CONFORMANCE_SCENARIOS.map((scenario) => `scenario ${scenario}`));
  });
});
