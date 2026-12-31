import type { AiSettings, ConfigureContext, MountedStores, ProfileExtension, StoreContext } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { composeProfileExtensions } from './compose.js';

const SETTINGS = {} as AiSettings;
const CONTEXT: ConfigureContext = { sourceIds: [] };
const STORE_CONTEXT = {} as StoreContext;
const noStores = (log: string[], name: string): MountedStores => ({ close: () => { log.push(`close ${name}`); return Promise.resolve(); }, stopRuns: () => { log.push(`stop ${name}`); return Promise.resolve(); } });

describe('composeProfileExtensions', () => {
  it('takes one resolver of the person, and refuses two that differ', () => {
    const resolver = () => undefined;
    const member = (name: string, principalResolver: () => undefined): ProfileExtension => ({ name, routeGroups: [], principalResolver });
    expect(composeProfileExtensions([member('a', resolver), member('b', resolver)]).principalResolver).toBe(resolver);
    expect(() => composeProfileExtensions([member('a', resolver), member('b', () => undefined)])).toThrow("'principalResolver'");
  });

  it('calls every attach hook on each member', () => {
    const seen: string[] = [];
    const member = (name: string): ProfileExtension => ({ name, routeGroups: [], attachLogger: () => seen.push(`logger ${name}`), attachAudit: () => seen.push(`audit ${name}`), attachDurableAudit: () => seen.push(`durable ${name}`), attachRecordQueue: () => seen.push(`queue ${name}`) });
    const composed = composeProfileExtensions([member('a'), member('b')]);
    composed.attachLogger?.({ warn: () => undefined });
    composed.attachAudit?.({ record: () => Promise.resolve() });
    composed.attachDurableAudit?.({ record: () => Promise.resolve() });
    composed.attachRecordQueue?.({ enqueue: () => undefined } as never);
    expect(seen).toEqual(['logger a', 'logger b', 'audit a', 'audit b', 'durable a', 'durable b', 'queue a', 'queue b']);
  });

  it('configures in order, gathers every problem and every warning, and stops nothing early', async () => {
    const order: string[] = [];
    const a: ProfileExtension = { name: 'a', routeGroups: [], configure: () => { order.push('a'); return Promise.resolve({ ok: true, warnings: [{ event: 'w', message: 'from a' }] }); } };
    const b: ProfileExtension = { name: 'b', routeGroups: [], configure: () => { order.push('b'); return Promise.resolve({ ok: false, problems: ['b problem'] }); } };
    const c: ProfileExtension = { name: 'c', routeGroups: [], configure: () => { order.push('c'); return Promise.resolve({ ok: false, problems: ['c problem'] }); } };
    expect(await composeProfileExtensions([a, b, c]).configure?.(SETTINGS, {}, CONTEXT)).toEqual({ ok: false, problems: ['b problem', 'c problem'] });
    expect(order).toEqual(['a', 'b', 'c']);
    expect(await composeProfileExtensions([a]).configure?.(SETTINGS, {}, CONTEXT)).toEqual({ ok: true, warnings: [{ event: 'w', message: 'from a' }] });
  });

  it('opens each member\'s stores, and one close and one stop end all of them', async () => {
    const log: string[] = [];
    const composed = composeProfileExtensions([{ name: 'a', routeGroups: [], openStores: () => noStores(log, 'a') }, { name: 'b', routeGroups: [] }, { name: 'c', routeGroups: [], openStores: () => noStores(log, 'c') }]);
    const stores = composed.openStores?.(STORE_CONTEXT);
    await stores?.stopRuns?.();
    await stores?.close();
    expect(log).toEqual(['stop a', 'stop c', 'close a', 'close c']);
  });

  it('closes every member even when one close fails, and then reports the failure', async () => {
    const closed: string[] = [];
    const failing: MountedStores = { close: () => Promise.reject(new Error('close failed')) };
    const composed = composeProfileExtensions([{ name: 'a', routeGroups: [], openStores: () => failing }, { name: 'b', routeGroups: [], openStores: () => ({ close: () => { closed.push('b'); return Promise.resolve(); } }) }]);
    await expect(composed.openStores?.(STORE_CONTEXT).close()).rejects.toThrow('close failed');
    expect(closed).toEqual(['b']);
  });

  it('stops every member\'s runs even when one stop fails, and reports the failure', async () => {
    const stopped: string[] = [];
    const failing: MountedStores = { close: () => Promise.resolve(), stopRuns: () => Promise.reject(new Error('stop failed')) };
    const composed = composeProfileExtensions([{ name: 'a', routeGroups: [], openStores: () => failing }, { name: 'b', routeGroups: [], openStores: () => ({ close: () => Promise.resolve(), stopRuns: () => { stopped.push('b'); return Promise.resolve(); } }) }]);
    await expect(composed.openStores?.(STORE_CONTEXT).stopRuns?.()).rejects.toThrow('stop failed');
    expect(stopped).toEqual(['b']);
  });

  it('closes the stores already opened when a later member fails to open, and throws that failure', async () => {
    const closed: string[] = [];
    const composed = composeProfileExtensions([{ name: 'a', routeGroups: [], openStores: () => ({ close: () => { closed.push('a'); return Promise.resolve(); } }) }, { name: 'b', routeGroups: [], openStores: () => { throw new Error('open failed'); } }]);
    expect(() => composed.openStores?.(STORE_CONTEXT)).toThrow('open failed');
    await Promise.resolve();
    expect(closed).toEqual(['a']);
  });

  it('concatenates the commands and has none when no member has one', () => {
    const command = (name: string) => ({ name, usage: name, run: () => Promise.resolve(0) });
    expect(composeProfileExtensions([{ name: 'a', routeGroups: [], commands: [command('x')] }, { name: 'b', routeGroups: [], commands: [command('y')] }]).commands?.map((entry) => entry.name)).toEqual(['x', 'y']);
    expect(composeProfileExtensions([{ name: 'a', routeGroups: [] }]).commands).toBeUndefined();
  });

  it('reads each member\'s route groups when they are read, not when they are composed', () => {
    let groups: ProfileExtension['routeGroups'] = [];
    const late: ProfileExtension = { name: 'late', get routeGroups() { return groups; } };
    const composed = composeProfileExtensions([late, { name: 'b', routeGroups: [{ routes: [] }] }]);
    expect(composed.routeGroups).toHaveLength(1);
    groups = [{ routes: [] }, { routes: [] }];
    expect(composed.routeGroups).toHaveLength(3);
  });

  it('takes each single-valued member from the one member that defines it', () => {
    const store = { availability: () => ({ available: true as const }) } as never;
    const getter = () => store;
    const composed = composeProfileExtensions([{ name: 'a', routeGroups: [], migrationsDirectory: '/m', evidencePacks: getter }, { name: 'b', routeGroups: [], migrationsDirectory: '/m', aiAvailability: () => ({ ask: { available: false }, summary: { available: false }, assistant: { available: false } }) }]);
    expect(composed.migrationsDirectory).toBe('/m');
    expect(composed.evidencePacks).toBe(getter);
    expect(composed.aiAvailability).toBeDefined();
    expect(composed.askClassifier).toBeUndefined();
    expect(composed.name).toBe('a+b');
  });

  it('refuses two members that define the same single-valued member differently, naming the second', () => {
    expect(() => composeProfileExtensions([{ name: 'a', routeGroups: [], migrationsDirectory: '/one' }, { name: 'b', routeGroups: [], migrationsDirectory: '/two' }])).toThrow(/'b'.*'migrationsDirectory'.*'a'/);
    expect(() => composeProfileExtensions([{ name: 'a', routeGroups: [], evidencePacks: () => undefined }, { name: 'b', routeGroups: [], evidencePacks: () => undefined }])).toThrow(/evidencePacks/);
    expect(() => composeProfileExtensions([{ name: 'a', routeGroups: [], policyProvider: () => undefined }, { name: 'b', routeGroups: [], policyProvider: () => undefined }])).toThrow(/policyProvider/);
  });

  it('joins the tasks of the members that provide them, in order, and provides none when no member does', () => {
    const task = (name: string) => ({ name, schedule: '1 2 * * *', run: () => Promise.resolve() });
    const context = { audit: { record: () => Promise.resolve() }, logger: { warn: () => undefined }, auditRetention: () => Promise.resolve({ days: 365, origin: 'default' as const }) };
    const composed = composeProfileExtensions([{ name: 'a', routeGroups: [], maintenanceTasks: () => [task('first')] }, { name: 'b', routeGroups: [] }, { name: 'c', routeGroups: [], maintenanceTasks: () => [task('second'), task('third')] }]);
    expect(composed.maintenanceTasks?.(context).map((member) => member.name)).toEqual(['first', 'second', 'third']);
    expect(composeProfileExtensions([{ name: 'b', routeGroups: [] }]).maintenanceTasks).toBeUndefined();
  });
});
