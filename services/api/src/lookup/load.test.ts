import { afterAll, describe, expect, it } from 'vitest';
import { LOOKUP_HOST, destinationOf, lookupFileText, lookupMapping, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { LookupConfigError } from './error.js';
import { loadLookupConfig } from './load.js';
import type { SourceModel } from '../mapping/model.js';

afterAll(removeLookupFolders);
const mapping = lookupMapping();
const [SOURCE] = mapping.sources as [SourceModel];
const load = (...destinations: Record<string, unknown>[]) => loadLookupConfig(makeLookupFile(lookupFileText(...destinations)), mapping);
const SENTINEL = 'SENTINEL-VALUE-9f2c';

describe('a valid lookup file', () => {
  it('gives each destination with its fields, default limits and a digest, and shows only the safe summary', () => {
    const registry = load(destinationOf({ credentialEnv: 'LOOKUP_ONE_KEY' }));
    const [destination] = registry.destinations();
    expect(registry.configured).toBe(true);
    expect(destination).toMatchObject({ id: 'outside-one', host: LOOKUP_HOST, kind: 'check', timeoutMs: 10_000, maxResultBytes: 16_384, allowPrivateAddress: false, credentialEnv: 'LOOKUP_ONE_KEY' });
    expect(destination?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(registry.summaries(SOURCE)).toEqual([{ id: 'outside-one', label: 'Outside one', host: LOOKUP_HOST, kind: 'check', internalNetwork: false, entityTypes: ['node_a'], parameterNames: ['subject_name', 'subject_code'], fieldsByType: [{ entityType: 'node_a', parameterNames: ['subject_name', 'subject_code'] }] }]);
    const shown = JSON.stringify(registry.summaries(SOURCE));
    for (const hidden of ['/v1/check', 'LOOKUP_ONE_KEY', '"name"', '"code"']) expect(shown).not.toContain(hidden);
  });

  it('lists the parameter names of each entity type apart, in the destination\'s order', () => {
    const registry = load(destinationOf({ fields: [{ entityType: 'node_a', property: 'name', parameter: 'subject_name' }, { entityType: 'node_b', property: 'key', parameter: 'other_key' }, { entityType: 'node_a', property: 'code', parameter: 'subject_code' }] }));
    expect(registry.summaries(SOURCE)[0]?.fieldsByType).toEqual([
      { entityType: 'node_a', parameterNames: ['subject_name', 'subject_code'] },
      { entityType: 'node_b', parameterNames: ['other_key'] },
    ]);
  });

  it('marks a destination that allows a private address as an internal network, and only that one', () => {
    const registry = load(destinationOf({ id: 'plain' }), destinationOf({ id: 'inside', url: 'https://10.1.2.3/check', allowPrivateAddress: true }));
    expect(registry.summaries(SOURCE).map((summary) => [summary.id, summary.internalNetwork])).toEqual([['plain', false], ['inside', true]]);
  });

  it('changes the digest when the URL, a field, the credential reference, a limit or the private flag changes', () => {
    const base = load(destinationOf()).destinations()[0]?.digest;
    const others = [
      destinationOf({ url: `https://${LOOKUP_HOST}/v2/check` }),
      destinationOf({ fields: [{ entityType: 'node_a', property: 'name', parameter: 'subject_name' }] }),
      destinationOf({ credentialEnv: 'OTHER_KEY' }),
      destinationOf({ timeoutMs: 5000 }),
      destinationOf({ maxResultBytes: 1024 }),
      destinationOf({ url: 'https://10.1.2.3/check', allowPrivateAddress: true }),
    ].map((entry) => load(entry).destinations()[0]?.digest);
    expect(new Set([base, ...others]).size).toBe(others.length + 1);
  });

  it('does not read the credential at load: an unset variable is no problem here', () => {
    expect(() => load(destinationOf({ credentialEnv: 'THIS_VARIABLE_IS_NOT_SET_ANYWHERE' }))).not.toThrow();
  });
});

const REFUSED: readonly (readonly [string, Record<string, unknown>, string])[] = [
  ['a non-https URL', destinationOf({ url: 'http://lookup.example.test/x' }), 'has a `url` that is not https'],
  ['a URL with credentials', destinationOf({ url: `https://user:${SENTINEL}@${LOOKUP_HOST}/x` }), 'has a `url` with credentials'],
  ['a URL with a query', destinationOf({ url: `https://${LOOKUP_HOST}/x?key=${SENTINEL}` }), 'has a `url` with a query'],
  ['a URL with a fragment', destinationOf({ url: `https://${LOOKUP_HOST}/x#${SENTINEL}` }), 'has a `url` with a fragment'],
  ['a URL that is not an address', destinationOf({ url: SENTINEL }), 'has a `url` that is not a valid address'],
  ['an IPv6 zone ID', destinationOf({ url: 'https://[fe80::1%25eth0]/x', allowPrivateAddress: true }), 'has a `url` that is not a valid address'],
  ['an unmapped entity type', destinationOf({ fields: [{ entityType: SENTINEL, property: 'name', parameter: 'p' }] }), 'names an entity type the mapping does not hold'],
  ['an unmapped property', destinationOf({ fields: [{ entityType: 'node_a', property: SENTINEL, parameter: 'p' }] }), 'names a property the mapping does not hold'],
  ['a parameter name outside the pattern', destinationOf({ fields: [{ entityType: 'node_a', property: 'name', parameter: `Bad ${SENTINEL}` }] }), 'outside the label pattern'],
  ['no fields', destinationOf({ fields: [] }), 'lists no `fields`'],
  ['more than 12 fields', destinationOf({ fields: Array.from({ length: 13 }, (_unused, index) => ({ entityType: 'node_a', property: 'name', parameter: `p_${index}` })) }), 'more than 12 fields'],
  ['a timeout above its ceiling', destinationOf({ timeoutMs: 30_001 }), '`timeoutMs` outside'],
  ['a result size above its ceiling', destinationOf({ maxResultBytes: 65_537 }), '`maxResultBytes` outside'],
  ['a credential reference that is not a variable name', destinationOf({ credentialEnv: `not a name ${SENTINEL}` }), '`credentialEnv` that is not a variable name'],
  ['an allowPrivateAddress that is not a boolean', destinationOf({ allowPrivateAddress: 'yes' }), '`allowPrivateAddress` that is not true or false'],
  ['a key that is not part of the format', destinationOf({ [SENTINEL]: 1 }), 'holds a key that is not part of the format'],
  ['a decimal IP literal without the flag', destinationOf({ url: 'https://2130706433/x' }), 'IP address as its host without'],
  ['a hex IP literal with the flag, that is loopback', destinationOf({ url: 'https://0x7f000001/x', allowPrivateAddress: true }), 'never allowed'],
  ['a short-form IP literal with the flag, that is loopback', destinationOf({ url: 'https://127.1/x', allowPrivateAddress: true }), 'never allowed'],
  ['an IPv6 loopback literal with the flag', destinationOf({ url: 'https://[::1]/x', allowPrivateAddress: true }), 'never allowed'],
  ['an IPv4-mapped IPv6 literal with the flag', destinationOf({ url: 'https://[::ffff:10.0.0.1]/x', allowPrivateAddress: true }), 'never allowed'],
  ['a public IP literal with the flag', destinationOf({ url: 'https://8.8.8.8/x', allowPrivateAddress: true }), 'never allowed'],
  ['a metadata literal with the flag', destinationOf({ url: 'https://169.254.169.254/x', allowPrivateAddress: true }), 'never allowed'],
  ['a private IPv6 literal without the flag', destinationOf({ url: 'https://[fd12:3456::1]/x' }), 'IP address as its host without'],
];

describe('an invalid lookup file', () => {
  it.each(REFUSED)('is refused for %s: one sentence naming the destination, no value from the file', (_label, entry, problem) => {
    let message = '';
    try {
      load(entry);
    } catch (error) {
      expect(error).toBeInstanceOf(LookupConfigError);
      message = (error as LookupConfigError).message;
    }
    expect(message).toMatch(/^invalid configuration: NEBURYX_LOOKUP_CONFIG destination outside-one /);
    expect(message).toContain(problem);
    expect(message).not.toContain(SENTINEL);
    expect(message).not.toContain('\n');
  });

  it('is refused for a duplicate id, naming the destination', () => {
    expect(() => load(destinationOf(), destinationOf())).toThrow('destination outside-one repeats an `id`');
  });

  it('is refused for more than 8 destinations', () => {
    const many = Array.from({ length: 9 }, (_unused, index) => destinationOf({ id: `d-${index}` }));
    expect(() => load(...many)).toThrow('lists more than 8 destinations');
  });

  it('is refused for text that is not YAML, a list that is not named destinations, and an alias', () => {
    for (const text of ['destinations: [unclosed', 'other: []', 'destinations: {}']) {
      expect(() => loadLookupConfig(makeLookupFile(text), mapping)).toThrow(LookupConfigError);
    }
  });

  it('is refused for a YAML alias, even where the result would be valid', () => {
    expect(() => loadLookupConfig(makeLookupFile('shared: &a []\ndestinations: *a'), mapping)).toThrow('YAML alias');
  });

  it('is refused for a file over 64 KiB, a missing file and a relative path, without reading or naming content', () => {
    expect(() => loadLookupConfig(makeLookupFile(`destinations: []\n# ${'x'.repeat(65_536)}`), mapping)).toThrow('larger than 65536 bytes');
    expect(() => loadLookupConfig('/no/such/lookup.yaml', mapping)).toThrow('does not name a file');
    expect(() => loadLookupConfig('lookup.yaml', mapping)).toThrow('must be an absolute path');
  });
});
