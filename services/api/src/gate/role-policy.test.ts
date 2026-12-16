import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import type { AuditEvent } from '../seams/seams.js';
import { gateRequest, harness, LOCAL_PRINCIPAL, TestExecutor, rowsOf } from '../testing/gate.js';

const person = (role: 'administrator' | 'investigator' | 'viewer' | null) => ({ ...LOCAL_PRINCIPAL, role });

describe('the gate under the role policy', () => {
  it('refuses a person with no role with ACCESS_DENIED before anything is read from the source', async () => {
    const principal = person(null);
    const events: AuditEvent[] = [];
    const executor = new TestExecutor(() => Promise.resolve(rowsOf(1)));
    const { gate } = harness({ executor, seams: { policy: createRolePolicy(), audit: { record: (event) => Promise.resolve(void events.push(event)) } } });
    await expect(gate.run(gateRequest({ principal }))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(executor.calls).toEqual([]);
    expect(events.map((event) => event.result)).toEqual(['denied']);
  });

  it.each(['administrator', 'investigator', 'viewer'] as const)('lets %s read a source', async (role) => {
    const executor = new TestExecutor(() => Promise.resolve(rowsOf(1)));
    const { gate } = harness({ executor, seams: { policy: createRolePolicy() } });
    await gate.run(gateRequest({ principal: person(role) }));
    expect(executor.calls).toHaveLength(1);
  });
});
