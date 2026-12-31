import { describe, expect, it } from 'vitest';
import { createRetentionRead, shownRetention } from './retention.js';

const read = (pinned: number | undefined, saved: () => Promise<{ version: number; days: number } | undefined>) => {
  const lines: unknown[] = [];
  let reads = 0;
  const retention = createRetentionRead({
    pinned,
    store: {
      readSavedRetention: () => {
        reads += 1;
        return saved();
      },
    },
    logger: { error: (fields: unknown) => void lines.push(fields) } as never,
  });
  return { retention, lines, reads: () => reads };
};

describe('the audit retention in force', () => {
  it('is the variable when it is set, with no saved value read', async () => {
    const { retention, reads } = read(400, () => Promise.reject(new Error('unreadable')));
    await expect(retention()).resolves.toEqual({ days: 400, origin: 'deployment' });
    expect(reads()).toBe(0);
  });

  it('is the saved value, else the default, read at each call', async () => {
    const values = [undefined, { version: 2, days: 730 }];
    const { retention } = read(undefined, () => Promise.resolve(values.shift()));
    await expect(retention()).resolves.toEqual({ days: 365, origin: 'default' });
    await expect(retention()).resolves.toEqual({ days: 730, origin: 'console' });
  });

  it('is nothing when the saved value cannot be read: it rejects with a fixed code and logs no text of the failure', async () => {
    const { retention, lines } = read(undefined, () => Promise.reject(new Error('connect to hunter2 failed')));
    await expect(retention()).rejects.toThrow('RETENTION_SETTING_UNREADABLE');
    expect(lines).toEqual([{ event: 'settings.retention_unreadable', code: 'RETENTION_SETTING_UNREADABLE' }]);
  });
});

describe('the audit retention the console shows', () => {
  const store = (saved: () => Promise<{ version: number; days: number } | undefined>) => ({ readSavedRetention: saved });
  const held = () => Promise.resolve({ version: 2, days: 730 });
  const unreadable = () => Promise.reject(new Error('bad row'));

  it('shows the default, then a saved value', async () => {
    await expect(shownRetention(undefined, store(() => Promise.resolve(undefined)))).resolves.toEqual({ days: 365, origin: 'default', saved: null, savedUnreadable: false, version: 1, changeable: true, asOf: expect.any(String) });
    await expect(shownRetention(undefined, store(held))).resolves.toEqual({ days: 730, origin: 'console', saved: 730, savedUnreadable: false, version: 2, changeable: true, asOf: expect.any(String) });
  });

  it('shows the variable when it is set, with what is saved or that it cannot be read', async () => {
    await expect(shownRetention(400, store(held))).resolves.toEqual({ days: 400, origin: 'deployment', saved: 730, savedUnreadable: false, version: 2, changeable: false, asOf: expect.any(String) });
    await expect(shownRetention(400, store(unreadable))).resolves.toEqual({ days: 400, origin: 'deployment', saved: null, savedUnreadable: true, version: 1, changeable: false, asOf: expect.any(String) });
  });

  it('shows no number when the saved value cannot be read and no variable is set', async () => {
    await expect(shownRetention(undefined, store(unreadable))).resolves.toEqual({ days: null, origin: null, saved: null, savedUnreadable: true, version: 1, changeable: false, asOf: expect.any(String) });
  });
});
