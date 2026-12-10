import { describe, expect, it, vi } from 'vitest';
import { createEnterpriseExtension } from './index.js';

const STORE_CONTEXT = { databaseUrl: 'postgres://app@db.example.test:5432/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 100, queryTimeoutMs: 100, newId: () => 'id', onConnectionError: () => undefined };
const OFF = { ask: false, summary: false, assistant: false };
const NONE = { ask: { available: false }, summary: { available: false }, assistant: { available: false }, agent: { available: false, reason: 'switched off' } };

function spied() {
  const makes = { run: vi.fn(), saved: vi.fn() };
  const extension = createEnterpriseExtension({ runStore: ((...args: unknown[]) => { makes.run(...args); throw new Error('a run store was opened'); }) as never, savedListStore: ((...args: unknown[]) => { makes.saved(...args); return { close: () => Promise.resolve(), transaction: () => Promise.reject(new Error('unused')) }; }) as never });
  return { extension, makes };
}

describe('the Ask extension loaded for the evidence packs alone', () => {
  it('mounts no route, opens no store and says every feature is unavailable', async () => {
    const { extension, makes } = spied();
    expect(await extension.configure?.({} as never, {}, { sourceIds: ['a'], features: OFF, evidenceOnly: true })).toEqual({ ok: true });
    expect(extension.routeGroups.flatMap((group) => group.routes)).toEqual([]);
    const stores = extension.openStores?.(STORE_CONTEXT);
    expect(makes.run).not.toHaveBeenCalled();
    expect(makes.saved).not.toHaveBeenCalled();
    await expect(stores?.stopRuns?.()).resolves.toBeUndefined();
    await expect(stores?.close()).resolves.toBeUndefined();
    expect(extension.aiAvailability?.()).toEqual(NONE);
    expect(extension.askClassifier?.()).toBeUndefined();
    expect(extension.caseSummarizer?.()).toBeUndefined();
    expect(extension.routeGroups.flatMap((group) => group.routes)).toEqual([]);
  });

  it.each([
    ['every feature off and the agent off, loaded some other way (the old switch)', { sourceIds: ['a'], features: OFF }],
    ['a provider feature on', { sourceIds: ['a'], features: { ask: false, summary: true, assistant: false } }],
    ['the agent wanted', { sourceIds: ['a'], features: OFF, agent: { wanted: true, explicit: false, only: true } }],
  ])('serves exactly what it served before when %s: the saved-list route is mounted and its store opened', async (_name, context) => {
    const { extension, makes } = spied();
    await extension.configure?.({} as never, {}, context);
    const stores = extension.openStores?.(STORE_CONTEXT);
    expect(extension.routeGroups.flatMap((group) => group.routes).length).toBeGreaterThan(0);
    expect(makes.saved).toHaveBeenCalledTimes(1);
    await stores?.close().catch(() => undefined);
  });
});
