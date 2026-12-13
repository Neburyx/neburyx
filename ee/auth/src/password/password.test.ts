import { describe, expect, it } from 'vitest';
import { createHashingQueue } from './hashing-queue.js';
import { hashPassword, verifyPassword } from './password-hash.js';
import { commonPasswordsOf, passwordProblem } from './password-rule.js';

const PHRASE = 'café by the river at noon';
const COMMON = commonPasswordsOf('Password1234\nshort1\nqwertyuiop123\r\ncafécafécafé\n\n');

describe('a password hash', () => {
  it('carries its parameters and its own salt, and verifies that password alone', async () => {
    const first = await hashPassword(PHRASE);
    const second = await hashPassword(PHRASE);

    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$/);
    expect(second).not.toBe(first);
    expect(first).not.toContain('river');
    expect(await verifyPassword(PHRASE, first)).toBe(true);
    expect(await verifyPassword(`${PHRASE} `, first)).toBe(false);
    expect(await verifyPassword(PHRASE.toUpperCase(), first)).toBe(false);
  });

  it('is the same for the composed and the decomposed form of a phrase', async () => {
    const stored = await hashPassword(PHRASE.normalize('NFD'));

    expect(await verifyPassword(PHRASE.normalize('NFC'), stored)).toBe(true);
  });

  it('verifies with the parameters stored in it', async () => {
    const older = await hashPassword(PHRASE, { memoryKiB: 8192, passes: 1, lanes: 2 });

    expect(older).toContain('m=8192,t=1,p=2');
    expect(await verifyPassword(PHRASE, older)).toBe(true);
  });

  it.each([
    'not a hash',
    '$argon2i$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=9999999,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=19456,t=99,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=19456,t=0,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA',
    '$argon2id$v=19$m=8,t=1,p=4$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAA',
  ])('verifies nothing against %s', async (stored) => {
    expect(await verifyPassword(PHRASE, stored)).toBe(false);
  });
});

describe('the password rule', () => {
  it('counts code points after normalizing, from 12 to 128', () => {
    expect(passwordProblem('x'.repeat(11), COMMON)).toBe('password-too-short');
    expect(passwordProblem('x'.repeat(12), COMMON)).toBeUndefined();
    expect(passwordProblem('x'.repeat(128), COMMON)).toBeUndefined();
    expect(passwordProblem('x'.repeat(129), COMMON)).toBe('password-too-long');
    expect(passwordProblem('\u{1F511}'.repeat(12), COMMON)).toBeUndefined();
    expect(passwordProblem('\u{1F511}'.repeat(11), COMMON)).toBe('password-too-short');
    expect(passwordProblem('é'.repeat(11), COMMON)).toBe('password-too-short');
    expect(passwordProblem('é'.repeat(128), COMMON)).toBeUndefined();
  });

  it('refuses a listed password in any letter case and either form, and keeps only the long ones', () => {
    for (const password of ['Password1234', 'PASSWORD1234', 'QwertyUiop123', 'caféCAFÉcafé']) expect(passwordProblem(password, COMMON)).toBe('password-too-common');
    expect(passwordProblem('Password12345', COMMON)).toBeUndefined();
    expect([...COMMON]).not.toContain('short1');
  });
});

/** Work that runs until the test ends it. */
function held() {
  let end = (): void => {};
  let started = false;
  const work = () => {
    started = true;
    return new Promise<string>((resolve) => {
      end = () => resolve('done');
    });
  };
  return { work, end: () => end(), started: () => started };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('the queue for hashing', () => {
  const limits = { atOnce: 2, waiting: 1, waitMs: 60_000 };

  it('runs so many at once, holds so many and answers the next busy without starting it', async () => {
    const queue = createHashingQueue(limits);
    const jobs = [held(), held(), held(), held()];
    const runs = jobs.map((job) => queue.run(job.work));

    await settle();
    expect(jobs.map((job) => job.started())).toEqual([true, true, false, false]);
    expect(await runs[3]).toEqual({ ok: false, reason: 'busy' });
    jobs[0]?.end();
    await settle();
    expect(jobs[2]?.started()).toBe(true);
    jobs[1]?.end();
    jobs[2]?.end();
    expect(await Promise.all(runs.slice(0, 3))).toEqual(Array(3).fill({ ok: true, value: 'done' }));
  });

  it('gives the place back after a failure', async () => {
    const queue = createHashingQueue({ ...limits, atOnce: 1 });

    await expect(queue.run(() => Promise.reject(new Error('no memory')))).rejects.toThrow('no memory');
    expect(await queue.run(() => Promise.resolve(1))).toEqual({ ok: true, value: 1 });
  });

  it('does not start what has waited too long or whose caller has gone, and keeps serving the rest', async () => {
    const queue = createHashingQueue({ atOnce: 1, waiting: 2, waitMs: 20 });
    const first = held();
    const running = queue.run(first.work);
    const late = held();
    const gone = held();
    const caller = new AbortController();
    const waitedOut = queue.run(late.work);
    const cancelled = queue.run(gone.work, caller.signal);

    caller.abort();
    expect(await cancelled).toEqual({ ok: false, reason: 'cancelled' });
    expect(await waitedOut).toEqual({ ok: false, reason: 'busy' });
    first.end();
    await running;
    expect([late.started(), gone.started()]).toEqual([false, false]);
    expect(await queue.run(() => Promise.resolve(2), caller.signal)).toEqual({ ok: false, reason: 'cancelled' });
    expect(await queue.run(() => Promise.resolve(3))).toEqual({ ok: true, value: 3 });
  });
});
