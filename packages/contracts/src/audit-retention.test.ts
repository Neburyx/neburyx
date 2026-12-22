import { describe, expect, it } from 'vitest';
import { parseAuditRetentionDays } from './audit-retention.js';

describe('the audit retention setting', () => {
  it('is 365 days when it is absent or empty', () => {
    expect([parseAuditRetentionDays(undefined), parseAuditRetentionDays('')]).toEqual([365, 365]);
  });

  it('takes a whole number of days from 90 to the largest the database takes', () => {
    expect(['90', '365', '2147483647'].map(parseAuditRetentionDays)).toEqual([90, 365, 2_147_483_647]);
  });

  it.each(['89', '0', '2147483648', '-90', '+90', '90.5', '9e2', ' 90', '90 ', '90d', 'ninety', '0x5a'])('refuses %j', (value) => {
    expect(parseAuditRetentionDays(value)).toBeUndefined();
  });
});
