import { describe, expect, it, vi } from 'vitest';
import { createApiClient, type Fetcher } from '../api/client.js';
import { READ_WAIT_MS } from '../api/read-wait.js';
import { createShellData } from './shell-data.js';

const ME = { principal: { id: '0198c0de-0000-7000-8000-00000000000a', displayName: 'Ada', role: 'investigator' }, capabilities: ['explore', 'save', 'export', 'ai'], edition: 'community', identityMode: 'user_based', sources: [{ sourceId: 'demo', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true }] };

describe('the shell after a read of who is there that failed, where people sign in', () => {
  it('reads again what gave up waiting once the account is read', async () => {
    vi.useFakeTimers();
    try {
      let account = 0;
      const sent: string[] = [];
      const fetcher: Fetcher = async (path) => {
        sent.push(path);
        if (path !== '/v1/me') return new Response(path === '/v1/sources' ? '{"sources":[]}' : '{}');
        return ++account === 1 ? new Response('', { status: 502 }) : new Response(JSON.stringify(ME));
      };
      const shell = createShellData(createApiClient(fetcher, { signInRequired: true }));
      shell.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(READ_WAIT_MS * 2);
      expect(sent).toEqual(['/v1/me']);

      shell.getState().reloadMe();
      await vi.advanceTimersByTimeAsync(0);
      expect(sent.filter((path) => path === '/v1/sources')).toHaveLength(1);
      expect(sent).toContain('/v1/ai/status');
    } finally {
      vi.useRealTimers();
    }
  });
});
