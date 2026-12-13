import type { AuditEvent, AuditSink, ExtensionLogger } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { recordMemberships } from './membership-record.js';

const ACTOR = { actorId: '0192f000-0000-7000-8000-000000000001', actorRole: 'viewer', traceId: 'tr-1' } as const;
const logger = () => ({ warn: vi.fn() }) as unknown as ExtensionLogger;

describe('recording a change of memberships', () => {
  it.each([
    ['only additions', { added: 2, removed: 0 }],
    ['only removals', { added: 0, removed: 1 }],
  ])('writes one event for %s', async (_, change) => {
    const events: AuditEvent[] = [];
    await recordMemberships({ audit: { record: (event) => Promise.resolve(void events.push(event)) }, logger: logger() }, ACTOR, change);

    expect(events).toEqual([{ ...ACTOR, action: 'team.membership.changed', result: 'success', detail: { membershipChange: change } }]);
  });

  it('writes nothing for no change', async () => {
    const record = vi.fn();
    await recordMemberships({ audit: { record }, logger: logger() }, ACTOR, { added: 0, removed: 0 });

    expect(record).not.toHaveBeenCalled();
  });

  it.each<[string, AuditSink | undefined]>([
    ['there is no handle', undefined],
    ['the handle rejects', { record: () => Promise.reject(new Error('refused')) }],
    ['the handle throws', { record: () => { throw new Error('refused'); } }],
  ])('answers and warns once when %s', async (_, audit) => {
    const log = logger();

    await expect(recordMemberships({ audit, logger: log }, ACTOR, { added: 1, removed: 0 })).resolves.toBeUndefined();

    expect(log.warn).toHaveBeenCalledExactlyOnceWith({ event: 'identity.audit_failed', traceId: 'tr-1' }, expect.any(String));
  });

  it('answers though the warning cannot be written', async () => {
    const throwing = { warn: () => { throw new Error('no log'); } } as unknown as ExtensionLogger;

    await expect(recordMemberships({ audit: undefined, logger: throwing }, ACTOR, { added: 1, removed: 0 })).resolves.toBeUndefined();
  });
});
