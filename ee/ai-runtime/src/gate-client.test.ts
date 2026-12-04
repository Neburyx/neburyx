import type { ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { gateClientOf } from './gate-client.js';

describe('the gate client of a request', () => {
  it('carries the nine capabilities of the request and nothing else', async () => {
    const sourceReadable = async (): Promise<void> => undefined;
    const request: Pick<ExtensionRequest, 'askSourceReadable' | 'investigationReadable'> = { askSourceReadable: sourceReadable };
    const client = gateClientOf(request);
    expect(Object.keys(client).sort()).toEqual(['findPattern', 'investigationAnchor', 'investigationReadable', 'patterns', 'readElements', 'readSourceElements', 'runner', 'sourceReadable', 'typeDescriptions']);
    expect(client.sourceReadable).toBe(sourceReadable);
    await expect(client.sourceReadable?.('s')).resolves.toBeUndefined();
  });

  it('leaves a member absent when the edition does not provide it', () => {
    const client = gateClientOf({});
    expect(client.runner).toBeUndefined();
    expect(client.readElements).toBeUndefined();
    expect(client.patterns).toBeUndefined();
  });

  it('does not copy any other member of the request, so AI code cannot reach one through it', () => {
    const client = gateClientOf({ signText: () => 'x', askSourceReadable: async () => undefined } as Pick<ExtensionRequest, 'askSourceReadable'>);
    expect(client).not.toHaveProperty('signText');
  });
});

describe('the runner of a gate client', () => {
  it('is the runner of the request as it is, with the members the edition gives it and no member added here', () => {
    const plain = { run: async () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) } as const;
    const withMembers = { ...plain, searchNarrowed: async () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }), searchableProperties: async () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } }) } as const;
    const runnerOf = (runner: typeof plain | typeof withMembers) => gateClientOf({ askRunner: () => runner as never }).runner?.({ sourceId: 's', mask: false });
    expect(Object.keys(runnerOf(plain) ?? {})).toEqual(['run']);
    expect(Object.keys(runnerOf(withMembers) ?? {}).sort()).toEqual(['run', 'searchNarrowed', 'searchableProperties']);
  });
});
