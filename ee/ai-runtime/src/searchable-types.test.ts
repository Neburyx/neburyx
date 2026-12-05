import type { AskRunner, AskSearchableRun } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { GateClient } from './gate-client.js';
import { searchableTypesOf } from './searchable-types.js';

const types = [{ entityType: 'Item', exact: ['name'], related: [] }];
const gateOf = (searchableProperties?: () => Promise<AskSearchableRun>): GateClient => ({ runner: () => ({ searchableProperties } as unknown as AskRunner) });

describe('the searchable properties of the bound source', () => {
  it('are the types the gate gave, asked for the bound source and mask', async () => {
    const scopes: unknown[] = [];
    const gate: GateClient = { runner: (scope) => (scopes.push(scope), { searchableProperties: async () => ({ status: 'ok', types }) } as unknown as AskRunner) };
    expect(await searchableTypesOf(gate, { sourceId: 's', mask: true })).toEqual(types);
    expect(scopes).toEqual([{ sourceId: 's', mask: true }]);
  });

  it('are none when the edition has no capability, the gate refuses, or the read fails', async () => {
    expect(await searchableTypesOf({}, { sourceId: 's', mask: false })).toEqual([]);
    expect(await searchableTypesOf(gateOf(), { sourceId: 's', mask: false })).toEqual([]);
    expect(await searchableTypesOf(gateOf(async () => ({ status: 'refused', refusal: { code: 'NOT_FOUND' } })), { sourceId: 's', mask: false })).toEqual([]);
    expect(await searchableTypesOf(gateOf(async () => Promise.reject(new Error('down'))), { sourceId: 's', mask: false })).toEqual([]);
    expect(await searchableTypesOf({ runner: () => { throw new Error('no runner for this source'); } }, { sourceId: 's', mask: false })).toEqual([]);
  });
});
