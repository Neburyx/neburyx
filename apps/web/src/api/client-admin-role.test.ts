import { describe, expect, it } from 'vitest';
import { me } from '../test-utils.js';
import { createApiClient, type Fetcher } from './client.js';

describe('the role change of an account', () => {
  it('goes out for an Administrator who holds no source grant, as the rest of the console does', async () => {
    const sent: string[] = [];
    const fetcher: Fetcher = async (path) => {
      sent.push(path);
      if (path === '/v1/me') return new Response(JSON.stringify(me({ identityMode: 'user_based', sources: [] })), { headers: { 'x-neburyx-proof': 'proof' } });
      return new Response(JSON.stringify({ version: 2 }));
    };
    const client = createApiClient(fetcher, { signInRequired: true });
    await client.getMe();

    expect(await client.putAdminUserRole('person-1', { role: 'viewer', expectedVersion: 1 })).toEqual({ ok: true, value: { version: 2 } });
    expect(sent).toEqual(['/v1/me', '/v1/admin/users/person-1/role']);
  });
});
