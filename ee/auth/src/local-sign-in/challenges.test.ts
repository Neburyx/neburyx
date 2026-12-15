import { describe, expect, it } from 'vitest';
import { CHALLENGE_LIMITS, createMemoryLoginChallenges, type LoginChallenge } from './challenges.js';

const HELD: LoginChallenge = { browser: 'digest-of-a-browser', account: { userId: '0198c0de-0000-7000-8000-00000000000a', credentialVersion: 1, credentialDigest: 'digest' }, passwordOk: true };

describe('the challenges of a sign-in', () => {
  it('gives each one back once, to its own token alone', async () => {
    const challenges = createMemoryLoginChallenges();
    const token = await challenges.open(HELD);
    const other = await challenges.open({ browser: 'another', account: undefined, passwordOk: false });

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(other).not.toBe(token);
    expect(await challenges.take('A'.repeat(43))).toBeUndefined();
    expect(await challenges.take(token)).toEqual(HELD);
    expect(await challenges.take(token)).toBeUndefined();
    expect(await challenges.take(other)).toEqual({ browser: 'another', account: undefined, passwordOk: false });
  });

  it('keeps one for five minutes and not a moment longer', async () => {
    let at = 1_000;
    const challenges = createMemoryLoginChallenges(() => at);
    const early = await challenges.open(HELD);
    const late = await challenges.open(HELD);

    at += 5 * 60_000 - 1;
    expect(await challenges.take(early)).toEqual(HELD);
    at += 1;
    expect(await challenges.take(late)).toBeUndefined();
  });

  it('holds only so many, dropping the oldest', async () => {
    expect(CHALLENGE_LIMITS.held).toBe(10_000);
    const challenges = createMemoryLoginChallenges(undefined, { lifetimeMs: 60_000, held: 3 });
    const tokens: string[] = [];
    for (let index = 0; index < 4; index += 1) tokens.push(await challenges.open(HELD));

    expect(challenges.contents().size).toBe(3);
    const taken = await Promise.all(tokens.map((token) => challenges.take(token)));
    expect(taken.map((found) => found !== undefined)).toEqual([false, true, true, true]);
  });

  it('holds what it was given, under a digest of the token', async () => {
    const challenges = createMemoryLoginChallenges(() => 0);
    const token = await challenges.open(HELD);

    expect([...challenges.contents().values()]).toEqual([{ challenge: HELD, expiresAt: 5 * 60_000 }]);
    expect(JSON.stringify([...challenges.contents()])).not.toContain(token);
  });
});
