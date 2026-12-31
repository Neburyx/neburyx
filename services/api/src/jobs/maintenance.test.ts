import { readFileSync } from 'node:fs';
import { idleExportDeps } from '../testing/export-deps.js';
import { MEMORY_TRANSACTION } from '../testing/memory-transaction.js';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import type { AuditEvent } from '../seams/seams.js';
import { maintenanceTasks, purgeDeletedInvestigations, purgeDeletedPatterns, type MaintenanceTaskDeps } from './maintenance.js';
import { validateTasks } from './tasks.js';

const HISTORY = { retention: () => Promise.resolve({ days: 365, origin: 'default' as const }), newId: () => '0192f000-0000-7000-8000-0000000000e1', pinned: undefined, startedAt: 0, now: () => 0 };
const NO_KEPT_CHATS = { readSavedThreadRetention: () => Promise.resolve(undefined), keptChatsExist: () => Promise.resolve(false), removeKeptChats: () => Promise.resolve(0) };

function depsWith(purge: MaintenanceTaskDeps['store']['purgeExpiredInvestigations'], audited: AuditEvent[] = [], lines: string[] = []): MaintenanceTaskDeps {
  return {
    ...idleExportDeps(),
    ...HISTORY,
    store: { ...NO_KEPT_CHATS, ensureAuditPartition: () => Promise.resolve(), purgeExpiredPatternHistory: () => Promise.resolve(0), purgeExpiredPatterns: () => Promise.resolve(0), purgeExpiredInvestigations: purge },
    audit: { record: (event) => { audited.push(event); return Promise.resolve(); } },
    logger: createLogger({ write: (line: string) => void lines.push(line) }),
  };
}

describe('the shipped maintenance tasks', () => {
  it('hold the two purges, the removal of purged files, the export expiry, the audit partitions, the pattern history and the removal of kept chats, once each, with only the last run at start, with a schedule that is a valid cron expression', () => {
    const tasks = maintenanceTasks(depsWith(() => Promise.resolve(0)));
    expect(tasks.map((task) => [task.name, task.schedule])).toEqual([['purge-deleted-investigations', '17 3 * * *'], ['remove-purged-files', '*/10 * * * *'], ['purge-deleted-patterns', '29 3 * * *'], ['expire-exports', '41 3 * * *'], ['audit-partitions', '23 2 * * *'], ['purge-pattern-history', '53 3 * * *'], ['remove-kept-assistant-chats', '53 3 * * *']]);
    expect(tasks.filter((task) => task.runAtStart === true).map((task) => task.name)).toEqual(['audit-partitions']);
    expect(() => validateTasks(tasks)).not.toThrow();
  });

  it('run the purge when the task runs', async () => {
    let runs = 0;
    const [task] = maintenanceTasks(depsWith(() => Promise.resolve(++runs)));
    await task?.run(undefined);
    expect(runs).toBe(1);
  });
});

describe('the export expiry task', () => {
  it('removes the old rows of audit exports', async () => {
    let removals = 0;
    const deps = depsWith(() => Promise.resolve(0));
    const task = maintenanceTasks({ ...deps, exports: { ...deps.exports, deleteOldAuditExports: () => Promise.resolve((removals += 1)) } }).find((each) => each.name === 'expire-exports');
    await task?.run(undefined);
    expect(removals).toBe(1);
  });
});

describe('purgeDeletedInvestigations', () => {
  it('records one purge event for each investigation before it is deleted, as the system, and logs the count only', async () => {
    const audited: AuditEvent[] = [];
    const lines: string[] = [];
    const count = await purgeDeletedInvestigations(depsWith(async (beforeDelete) => {
      await beforeDelete({ id: '0192f000-0000-7000-8000-0000000000c1', sourceId: 'demo' }, MEMORY_TRANSACTION);
      await beforeDelete({ id: '0192f000-0000-7000-8000-0000000000c2', sourceId: 'demo' }, MEMORY_TRANSACTION);
      return 2;
    }, audited, lines));
    expect(count).toBe(2);
    expect(audited).toEqual([expect.objectContaining({ action: 'investigation.purge', actorRole: 'system', sourceId: 'demo' }), expect.objectContaining({ action: 'investigation.purge' })]);
    const logged = lines.join('');
    expect(logged).toContain('investigation.purged');
    expect(logged).not.toContain('0192f000-0000-7000-8000-0000000000c1');
  });

  it('raises when the audit sink rejects an event, so the runner retries the task', async () => {
    const deps: MaintenanceTaskDeps = { ...idleExportDeps(), ...HISTORY, store: { ...NO_KEPT_CHATS, ensureAuditPartition: () => Promise.resolve(), purgeExpiredPatternHistory: () => Promise.resolve(0), purgeExpiredPatterns: () => Promise.resolve(0), purgeExpiredInvestigations: async (beforeDelete) => { await beforeDelete({ id: 'x', sourceId: 'demo' }, MEMORY_TRANSACTION); return 1; } }, audit: { record: () => Promise.reject(new Error('the sink is down')) }, logger: createLogger({ write: () => undefined }) };
    await expect(purgeDeletedInvestigations(deps)).rejects.toThrow('the sink is down');
  });
});

describe('purgeDeletedPatterns', () => {
  it('records one purge event for each pattern as the system, with the source and nothing of the pattern, and logs the count only', async () => {
    const audited: AuditEvent[] = [];
    const lines: string[] = [];
    const deps: MaintenanceTaskDeps = {
      ...depsWith(() => Promise.resolve(0), audited, lines),
      store: {
        ...NO_KEPT_CHATS,
        ensureAuditPartition: () => Promise.resolve(),
        purgeExpiredPatternHistory: () => Promise.resolve(0),
        purgeExpiredInvestigations: () => Promise.resolve(0),
        purgeExpiredPatterns: async (beforeDelete) => {
          await beforeDelete({ id: '0192f000-0000-7000-8000-0000000000d1', sourceId: 'demo' }, MEMORY_TRANSACTION);
          await beforeDelete({ id: '0192f000-0000-7000-8000-0000000000d2', sourceId: 'demo' }, MEMORY_TRANSACTION);
          return 2;
        },
      },
    };
    expect(await purgeDeletedPatterns(deps)).toBe(2);
    expect(audited).toEqual([expect.objectContaining({ action: 'pattern.purge', actorId: 'system', actorRole: 'system', sourceId: 'demo' }), expect.objectContaining({ action: 'pattern.purge' })]);
    expect(audited.every((event) => event.resourceRef === undefined && event.detail === undefined)).toBe(true);
    const logged = lines.join('');
    expect(logged).toContain('pattern.purged');
    expect(logged).not.toContain('0192f000-0000-7000-8000-0000000000d1');
  });

  it('raises when the audit sink rejects an event, so the runner retries the task', async () => {
    const deps: MaintenanceTaskDeps = {
      ...depsWith(() => Promise.resolve(0)),
      store: { ...NO_KEPT_CHATS, ensureAuditPartition: () => Promise.resolve(), purgeExpiredPatternHistory: () => Promise.resolve(0), purgeExpiredInvestigations: () => Promise.resolve(0), purgeExpiredPatterns: async (beforeDelete) => (await beforeDelete({ id: 'x', sourceId: 'demo' }, MEMORY_TRANSACTION), 1) },
      audit: { record: () => Promise.reject(new Error('the sink is down')) },
    };
    await expect(purgeDeletedPatterns(deps)).rejects.toThrow('the sink is down');
  });
});

describe('the removal of expired pattern history', () => {
  const run = async (purge: MaintenanceTaskDeps['store']['purgeExpiredPatternHistory']) => {
    const lines: string[] = [];
    const deps = depsWith(() => Promise.resolve(0), [], lines);
    const task = maintenanceTasks({ ...deps, retention: () => Promise.resolve({ days: 120, origin: 'console' as const }), store: { ...deps.store, purgeExpiredPatternHistory: purge } }).find((entry) => entry.name === 'purge-pattern-history');
    return { task, lines };
  };

  it('runs in its own queue under its own key, with the retention and a new id, and logs the number', async () => {
    const calls: unknown[] = [];
    const { task, lines } = await run((...call) => {
      calls.push(call);
      return Promise.resolve(3);
    });
    expect(task).toMatchObject({ queue: 'purge-pattern-history', jobKey: 'purge-pattern-history' });
    await task?.run(undefined);
    expect(calls).toEqual([[120, '0192f000-0000-7000-8000-0000000000e1', 'purge']]);
    expect(lines.join('')).toContain('"count":3');
    expect(lines.join('')).toContain('"retentionDays":120,"retentionOrigin":"console"');
  });

  it('removes nothing when the retention cannot be read', async () => {
    let asked = 0;
    const deps = depsWith(() => Promise.resolve(0));
    const task = maintenanceTasks({ ...deps, retention: () => Promise.reject(new Error('unreadable')), store: { ...deps.store, purgeExpiredPatternHistory: () => Promise.resolve((asked += 1)) } }).find((entry) => entry.name === 'purge-pattern-history');
    await expect(task?.run(undefined)).rejects.toThrow('PATTERN_HISTORY_PURGE_FAILED');
    expect(asked).toBe(0);
  });

  it('fails with a fixed code and never the store\'s own text', async () => {
    const { task, lines } = await run(() => Promise.reject(new Error('password authentication failed for user secret')));
    await expect(task?.run(undefined)).rejects.toThrow('PATTERN_HISTORY_PURGE_FAILED');
    expect(lines.join('')).not.toContain('secret');
  });

  it('is described in the audit storage documentation, with or without a sign-in mode', () => {
    const text = readFileSync(new URL('../../../../docs/audit-storage.md', import.meta.url), 'utf8');
    const section = text.slice(text.indexOf('## Retention'), text.indexOf('## Going back'));
    expect(section).toContain('**Pattern history.**');
    expect(section).toContain('with or without a sign-in mode');
  });
});
