import type { RunRecordRemovalContext } from '@neburyx/contracts';
import { afterEach, describe, expect, it } from 'vitest';
import { clearRegisteredExtension, loadProfileExtension, registerProfileExtension, registeredExtensionLoader, startRunRecordRemoval } from './extension.js';

afterEach(clearRegisteredExtension);

describe('the extension registry', () => {
  it('holds the loader that an entry script registers and nothing before', () => {
    expect(registeredExtensionLoader()).toBeUndefined();
    const loader = { load: async () => ({ name: 'fake', routeGroups: [] }) };
    registerProfileExtension(loader);
    expect(registeredExtensionLoader()).toBe(loader);
    clearRegisteredExtension();
    expect(registeredExtensionLoader()).toBeUndefined();
  });

  it('loads an extension with no routes', async () => {
    const extension = { name: 'fake', routeGroups: [] };
    expect(await loadProfileExtension({ load: async () => extension })).toEqual({ ok: true, extension });
  });
});

describe('the start of the removal of old run records', () => {
  const contextWith = (warnings: unknown[]): RunRecordRemovalContext => ({ logger: { warn: (...args: unknown[]) => void warnings.push(args) } }) as unknown as RunRecordRemovalContext;
  const load = async () => ({ name: 'none', routeGroups: [] });

  it('opens the removal with what it is given', async () => {
    const context = contextWith([]);
    const removal = { close: async () => undefined };
    const given: RunRecordRemovalContext[] = [];
    expect(await startRunRecordRemoval({ load, loadRunRecordRemoval: async () => (own) => (given.push(own), removal) }, context)).toBe(removal);
    expect(given).toEqual([context]);
  });

  it('starts none where the build has no such code', async () => {
    expect(await startRunRecordRemoval(undefined, contextWith([]))).toBeUndefined();
    expect(await startRunRecordRemoval({ load }, contextWith([]))).toBeUndefined();
  });

  it.each([
    ['the code cannot be loaded', () => Promise.reject(Object.assign(new Error('secret path'), { code: 'ERR_MODULE_NOT_FOUND' }))],
    ['it cannot be opened', async () => () => {
      throw Object.assign(new Error('secret value'), { code: 'ERR_MODULE_NOT_FOUND' });
    }],
  ])('warns without the message and lets the start go on where %s', async (_name, loadRunRecordRemoval) => {
    const warnings: unknown[] = [];
    expect(await startRunRecordRemoval({ load, loadRunRecordRemoval }, contextWith(warnings))).toBeUndefined();
    expect(warnings).toEqual([[{ event: 'run-records.removal_not_started', cause: 'ERR_MODULE_NOT_FOUND' }, 'old run records are not being removed: the removal could not be started']]);
  });
});
