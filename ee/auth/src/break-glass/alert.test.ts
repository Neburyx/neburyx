import { describe, expect, it } from 'vitest';
import { countBreakGlassFailure, type FailureAlert } from './alert.js';

async function alerted(query: () => Promise<{ rows: { id: string }[] }>) {
  const lines: object[] = [];
  const alert: FailureAlert = {
    throttle: { countBreakGlassFailure: async () => 5 },
    since: 0,
    pool: { query } as unknown as FailureAlert['pool'],
    audit: { record: async () => undefined },
    logger: { info: () => undefined, warn: (fields) => void lines.push(fields) },
  };
  await countBreakGlassFailure(alert, 'trace');
  return lines;
}

describe('the alert line', () => {
  it('tells an account that could not be asked from none', async () => {
    expect(await alerted(async () => ({ rows: [] }))).toEqual([{ event: 'identity.break_glass_alert', failures: 5 }]);
    expect(await alerted(() => Promise.reject(new Error('no database')))).toEqual([{ event: 'identity.break_glass_alert', failures: 5, accountUnread: true }]);
  });
});
