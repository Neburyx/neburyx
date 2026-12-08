import { afterAll, describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { appOf, boot, NO_PROVIDER, noSource, removeAgentBootFolders, statusOf, UNKNOWN_INVESTIGATION, withSource, type Booted } from '../testing/agent-boot.js';

afterAll(removeAgentBootFolders);

const URL = `/v1/investigations/${UNKNOWN_INVESTIGATION}/checked-list`;
const mounted = (booted: Booted): boolean => registeredRoutesOf(appOf(booted)).some((entry) => entry.method === 'GET' && entry.url === '/v1/investigations/:id/checked-list');

describe('the read of a saved checked list', () => {
  it('MountedWhileAgentUnavailable: is mounted wherever the extension is loaded, the agent available or not configured', async () => {
    for (const config of [withSource, noSource]) {
      const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: config });
      expect(booted.errors.join('')).toBe('');
      expect(booted.loads()).toBe(1);
      expect(mounted(booted)).toBe(true);
      const answer = await appOf(booted).inject({ url: URL });
      expect([answer.statusCode, (answer.json() as { error?: { code?: string } }).error?.code]).toEqual([404, 'NOT_FOUND']);
      await appOf(booted).close();
    }
    const unconfigured = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: noSource });
    expect((await statusOf(unconfigured)).agent).toEqual({ available: false, reason: 'not configured' });
    expect(mounted(unconfigured)).toBe(true);
    await appOf(unconfigured).close();
  });

  it('PlainNotFoundWithoutExtension: a build without the extension has no such route, and its 404 names neither the agent nor the extension', async () => {
    const without = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource }, { build: 'without-extension' });
    expect(mounted(without)).toBe(false);
    const answer = await appOf(without).inject({ url: URL });
    expect(answer.statusCode).toBe(404);
    expect(answer.body.toLowerCase()).not.toMatch(/agent|extension|checked|saved/);
    await appOf(without).close();
  });
});
