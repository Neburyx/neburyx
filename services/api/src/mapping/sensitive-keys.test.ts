import { MAX_SENSITIVE_FIELD_KEY, MAX_SENSITIVE_FIELD_KEYS } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { baseSource, expectRefused, load } from '../testing/mapping.js';

const entity = (type: string, pii: readonly string[]) => ({ type, label: 'NodeC', stable_id: 'id', pii: [...pii] });
const source = (type: string, pii: readonly string[]) => baseSource({ entities: [entity(type, pii)], relationships: [] });
const names = (count: number): string[] => Array.from({ length: count }, (_, at) => `p${at}`);

describe('the pii properties of a source and the record of a reveal', () => {
  it('refuses one more property than a record can list', () => {
    expectRefused(source('node_c', names(MAX_SENSITIVE_FIELD_KEYS + 1)), 'sources[0].entities', 'may mark at most');
  });

  it('refuses a key longer than a record can hold', () => {
    expectRefused(source('node_c', ['p'.repeat(MAX_SENSITIVE_FIELD_KEY - 'node_c'.length)]), 'sources[0].entities', 'characters together');
  });

  it('takes as many and as long as a record holds', () => {
    expect(() => load(source('node_c', names(MAX_SENSITIVE_FIELD_KEYS)))).not.toThrow();
    expect(() => load(source('node_c', ['p'.repeat(MAX_SENSITIVE_FIELD_KEY - 'node_c.'.length)]))).not.toThrow();
  });
});
