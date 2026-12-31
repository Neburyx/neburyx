import { describe, expect, it } from 'vitest';
import { auditAddress, narrowingOfAddress } from './audit-address.js';

describe('the address of the Audit log', () => {
  it('reads back what it was made of', () => {
    const narrowing = { from: '2026-03-01', to: '2026-03-31', action: 'user.invite', result: 'success' } as const;
    expect(narrowingOfAddress(new URL(auditAddress(narrowing), 'http://localhost').search)).toEqual(narrowing);
    expect(narrowingOfAddress('?action=user.invite')).toEqual({ action: 'user.invite' });
    expect(narrowingOfAddress('')).toEqual({});
  });

  it.each([
    'from=2026-03-01&action=user.invite',
    'from=2026-02-30&to=2026-03-01',
    'from=2026-03-02&to=2026-03-01',
    'from=2026-01-01&to=2026-03-01',
    'from=today&to=today',
    'from=1969-12-31&to=1969-12-31',
    'action=nothing.known&result=success',
    'action=constructor',
    'result=maybe&action=user.invite',
  ])('asks for nothing when %s cannot be read in every part', (search) => {
    expect(narrowingOfAddress(`?${search}`)).toEqual({});
  });
});
