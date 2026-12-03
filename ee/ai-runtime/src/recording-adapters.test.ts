import { afterEach, describe, expect, it, vi } from 'vitest';
import { BudgetReached, percentileOf, recordingProvider, replayProvider } from './recording-adapters.js';
import { promptRecordOf, type ModelAnswer, type ModelProvider, type ModelRequest } from './reply-contract.js';

const SIGNAL = new AbortController().signal;
const request = (values: string): ModelRequest => ({ promptId: 'test.prompt', version: 1, instructions: 'Fixed instructions.', values });

function scripted(answers: Readonly<Record<string, ModelAnswer | Error>>): ModelProvider & { readonly calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    complete: async (asked) => {
      calls.push(asked.values);
      const answer = answers[asked.values];
      if (answer === undefined) throw new Error('no scripted answer');
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

const prompt = promptRecordOf(request('x'));
const ANSWERS: Readonly<Record<string, ModelAnswer | Error>> = {
  known: { status: 'ok', text: 'REPLY', usage: { kind: 'known', inputTokens: 10, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 2 }, model: 'm', prompt },
  unknown: { status: 'ok', text: 'OTHER', usage: { kind: 'unknown' }, model: 'm', prompt },
  declined: { status: 'refused', usage: { kind: 'known', inputTokens: 1, outputTokens: 0 }, prompt },
  failed: { status: 'failed', code: 'rate-limited', prompt },
  thrown: new Error('provider down'),
};

afterEach(() => vi.useRealTimers());

describe('the recording provider', () => {
  it('keeps the answer to each question in the form a replay reads, the same bytes as the product has always written', async () => {
    const inner = scripted(ANSWERS);
    const recording = recordingProvider(inner, 10, () => 0);
    for (const values of ['known', 'unknown', 'declined', 'failed']) await recording.provider.complete({ ...request(values), values }, SIGNAL);
    await expect(recording.provider.complete(request('thrown'), SIGNAL)).rejects.toThrow('provider down');
    expect(JSON.stringify([...recording.answers()])).toBe('[["known",{"reply":"REPLY"}],["unknown",{"reply":"OTHER"}],["declined",{"declined":true}],["failed",{"failure":"rate-limited"}],["thrown",{"failure":"provider-error"}]]');
  });

  it('counts known counts with the cache counts, a missing count as without counts, failed and thrown calls, and rethrows the same error', async () => {
    const recording = recordingProvider(scripted(ANSWERS), 10, () => 0);
    const thrown = ANSWERS.thrown;
    for (const values of ['known', 'unknown', 'declined', 'failed']) await recording.provider.complete(request(values), SIGNAL);
    await expect(recording.provider.complete(request('thrown'), SIGNAL)).rejects.toBe(thrown);
    expect(recording.usage()).toEqual({ calls: 5, failed: 2, inputTokens: 11, outputTokens: 4, cacheReadTokens: 3, cacheWriteTokens: 2, withoutCounts: 3, medianMs: 0, p95Ms: 0 });
  });

  it('reads the clock it is given, and Date.now when it is given none', async () => {
    let tick = 0;
    const clock = (): number => (tick += 5);
    const given = recordingProvider(scripted(ANSWERS), 10, clock);
    await given.provider.complete(request('known'), SIGNAL);
    expect(given.usage()).toMatchObject({ medianMs: 5, p95Ms: 5 });
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const inner: ModelProvider = { complete: async () => (vi.setSystemTime(1_250), ANSWERS.known as ModelAnswer) };
    const defaulted = recordingProvider(inner, 10);
    await defaulted.provider.complete(request('known'), SIGNAL);
    expect(defaulted.usage()).toMatchObject({ medianMs: 250 });
  });

  it('never makes the call that would pass the budget and throws the budget error', async () => {
    const inner = scripted(ANSWERS);
    const recording = recordingProvider(inner, 2, () => 0);
    await recording.provider.complete(request('known'), SIGNAL);
    await recording.provider.complete(request('unknown'), SIGNAL);
    const refused = await recording.provider.complete(request('failed'), SIGNAL).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(BudgetReached);
    expect(inner.calls).toEqual(['known', 'unknown']);
    expect(recording.usage().calls).toBe(2);
  });

  it('does not keep the request beyond the question that is the key', async () => {
    const recording = recordingProvider(scripted(ANSWERS), 5, () => 0);
    await recording.provider.complete({ ...request('known'), instructions: 'SECRET-INSTRUCTIONS' }, SIGNAL);
    expect(JSON.stringify([...recording.answers()])).not.toContain('SECRET-INSTRUCTIONS');
  });

  it('takes a percentile by nearest rank, 0 for none', () => {
    expect(percentileOf([], 0.5)).toBe(0);
    expect(percentileOf([9, 1, 5, 3], 0.5)).toBe(3);
    expect(percentileOf([9, 1, 5, 3], 0.95)).toBe(9);
  });
});

describe('the replay provider', () => {
  const answers = new Map<string, { reply: string } | { declined: true } | { failure: 'timeout' }>([
    ['q-reply', { reply: 'RECORDED' }],
    ['q-declined', { declined: true }],
    ['q-failure', { failure: 'timeout' }],
  ]);

  it('answers a reply, a declined entry, a failure code and a missing entry, with an unknown usage and the prompt of the request', async () => {
    const replay = replayProvider(answers);
    expect(await replay.complete(request('q-reply'), SIGNAL)).toEqual({ status: 'ok', text: 'RECORDED', usage: { kind: 'unknown' }, model: 'replay', prompt: promptRecordOf(request('q-reply')) });
    expect(await replay.complete(request('q-declined'), SIGNAL)).toEqual({ status: 'refused', usage: { kind: 'unknown' }, prompt: promptRecordOf(request('q-declined')) });
    expect(await replay.complete(request('q-failure'), SIGNAL)).toEqual({ status: 'failed', code: 'timeout', usage: { kind: 'unknown' }, prompt: promptRecordOf(request('q-failure')) });
    expect(await replay.complete(request('q-missing'), SIGNAL)).toEqual({ status: 'failed', code: 'provider-error', usage: { kind: 'unknown' }, prompt: promptRecordOf(request('q-missing')) });
  });
});
