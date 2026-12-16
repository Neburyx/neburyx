import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { AuditPartitionsError, auditPartitionsTask, ensureAuditPartitions, monthsToKeep } from './audit-partitions.js';
import { validateTasks } from './tasks.js';

function recording(failing: readonly string[] = []) {
  const made: string[] = [];
  const lines: string[] = [];
  return {
    made,
    lines,
    store: {
      ensureAuditPartition: (month: string) => {
        made.push(month);
        return failing.includes(month) ? Promise.reject(new Error('driver text with private detail')) : Promise.resolve();
      },
    },
    logger: createLogger({ write: (line: string) => void lines.push(line) }),
  };
}

describe('the months the task keeps', () => {
  it('are the current UTC month and the next two', () => {
    expect(monthsToKeep(new Date('2026-12-15T10:00:00Z'))).toEqual(['2026-12-01', '2027-01-01', '2027-02-01']);
  });

  it('take the month from the UTC clock, not the zone of the process', () => {
    expect(monthsToKeep(new Date('2026-12-31T23:30:00-05:00'))).toEqual(['2027-01-01', '2027-02-01', '2027-03-01']);
    expect(monthsToKeep(new Date('2027-01-01T00:30:00+09:00'))).toEqual(['2026-12-01', '2027-01-01', '2027-02-01']);
  });

  it('turn the year over, and give the first day of the month at the instant it begins', () => {
    expect(monthsToKeep(new Date('2026-11-30T23:59:59.999Z'))).toEqual(['2026-11-01', '2026-12-01', '2027-01-01']);
    expect(monthsToKeep(new Date('2026-12-01T00:00:00.000Z'))[0]).toBe('2026-12-01');
  });
});

describe('ensureAuditPartitions', () => {
  it('asks for the three months, and asks for the same again on a second run', async () => {
    const rig = recording();
    const deps = { store: rig.store, logger: rig.logger, clock: () => new Date('2026-12-15T10:00:00Z') };
    await ensureAuditPartitions(deps);
    await ensureAuditPartitions(deps);
    expect(rig.made).toEqual(['2026-12-01', '2027-01-01', '2027-02-01', '2026-12-01', '2027-01-01', '2027-02-01']);
  });

  it('asks for the month the clock has moved into, with the two after it', async () => {
    const rig = recording();
    let now = new Date('2026-12-15T10:00:00Z');
    const deps = { store: rig.store, logger: rig.logger, clock: () => now };
    await ensureAuditPartitions(deps);
    now = new Date('2027-03-02T00:00:01Z');
    await ensureAuditPartitions(deps);
    expect(rig.made.slice(3)).toEqual(['2027-03-01', '2027-04-01', '2027-05-01']);
  });

  it('tries every month when one fails, then fails, and logs the month and a fixed code and nothing of the driver', async () => {
    const rig = recording(['2027-01-01']);
    const outcome = ensureAuditPartitions({ store: rig.store, logger: rig.logger, clock: () => new Date('2026-12-15T10:00:00Z') });
    await expect(outcome).rejects.toBeInstanceOf(AuditPartitionsError);
    await expect(outcome).rejects.toMatchObject({ months: ['2027-01-01'] });
    expect(rig.made).toEqual(['2026-12-01', '2027-01-01', '2027-02-01']);
    const logged = rig.lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry['event'] === 'audit.partition_failed');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ month: '2027-01-01', code: 'AUDIT_PARTITION_CREATE_FAILED' });
    expect(rig.lines.join('')).not.toMatch(/driver text|private detail/);
  });
});

describe('the audit partitions task', () => {
  it('is named once, runs at start, and has a schedule that is a valid cron expression', () => {
    const rig = recording();
    const task = auditPartitionsTask({ store: rig.store, logger: rig.logger });
    expect(task).toMatchObject({ name: 'audit-partitions', runAtStart: true });
    expect(() => validateTasks([task])).not.toThrow();
  });

  it('makes the partitions when it runs', async () => {
    const rig = recording();
    const task = auditPartitionsTask({ store: rig.store, logger: rig.logger, clock: () => new Date('2026-12-15T10:00:00Z') });
    await task.run(undefined);
    expect(rig.made).toEqual(['2026-12-01', '2027-01-01', '2027-02-01']);
  });
});
