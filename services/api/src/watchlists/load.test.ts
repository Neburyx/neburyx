import { chmodSync, mkdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateScreeningSet } from '@neburyx-kit/screening/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { IDENTIFIERS_OF_THE_FIXTURE, NAMES_OF_THE_FIXTURE, approvalText, fixtureList, makeWatchlistsFolder, removeWatchlistsFolders, sha256Of } from '../testing/watchlists.js';
import { WatchlistError } from './error.js';
import { MAX_APPROVAL_FILE_BYTES, MAX_LIST_FILE_BYTES } from './limits.js';
import { loadWatchlists } from './load.js';

afterAll(removeWatchlistsFolders);

const json = (value: unknown): string => JSON.stringify(value);
const refusal = (folder: string): WatchlistError => {
  try {
    loadWatchlists(folder);
  } catch (error) {
    if (error instanceof WatchlistError) return error;
    throw error;
  }
  throw new Error('the folder was loaded');
};
const entriesOf = (count: number) => Array.from({ length: count }, (_value, index) => ({ entryId: `e${index}`, names: [`name ${index}`], identifiers: [] }));
const listWith = (entries: readonly unknown[]) => fixtureList('invented-list', 'v1', { entries });

describe('a list that is refused', () => {
  it.each([
    ['text that is not JSON', 'not json at all', 'invalid-shape', 'invalid-shape at $'],
    ['JSON that is not a list at its root', 'null', 'invalid-shape', 'invalid-shape at $'],
    ['a shape the library refuses', json({ listId: 'a' }), 'invalid-shape', 'invalid-shape at'],
    ['an entry with more than twenty names', json(listWith([{ entryId: 'e1', names: Array.from({ length: 21 }, (_v, i) => `n${i}`), identifiers: [] }])), 'too-many-values', 'too-many-values at entries.0'],
    ['a name that is too long', json(listWith([{ entryId: 'e1', names: ['x'.repeat(257)], identifiers: [] }])), 'value-too-long', 'value-too-long at entries.0'],
    ['more entries than the library allows', json(listWith(entriesOf(100001))), 'too-many-entries', 'too-many-entries at'],
    ['a repeated entry', json(listWith([{ entryId: 'e1', names: ['a b'], identifiers: [] }, { entryId: 'e1', names: ['c d'], identifiers: [] }])), 'duplicate-entry', 'duplicate-entry at'],
    ['a name that normalizes to nothing', json(listWith([{ entryId: 'e1', names: ['--'], identifiers: [] }])), 'empty-normalized-value', 'empty-normalized-value at'],
  ])('is refused for %s, naming the file, the library code and the place', (_label, text, code, fragment) => {
    const folder = makeWatchlistsFolder({ 'a-list.json': text }, ['a-list.json']);
    const error = refusal(folder);
    expect(error.code).toBe(code);
    expect(error.message).toMatch(/^invalid watchlists: a-list\.json is refused: /);
    expect(error.message).toContain(fragment);
    expect(error.message.split('\n')).toHaveLength(1);
  });

  it('puts no name or identifier of the file in the message', () => {
    const text = json(fixtureList('invented-list', 'v1', { entries: [{ entryId: 'e1', names: [NAMES_OF_THE_FIXTURE[0]], identifiers: [] }, { entryId: 'e1', names: [NAMES_OF_THE_FIXTURE[1]], identifiers: [{ kind: 'serial', value: IDENTIFIERS_OF_THE_FIXTURE[0] }] }] }));
    const error = refusal(makeWatchlistsFolder({ 'a-list.json': text }, ['a-list.json']));
    expect(error.code).toBe('duplicate-entry');
    for (const value of [...NAMES_OF_THE_FIXTURE, ...IDENTIFIERS_OF_THE_FIXTURE]) expect(error.message).not.toContain(value);
  });

  it('puts no name or identifier of the fixture in the message of any refusal the loader can make', () => {
    const [a, b] = NAMES_OF_THE_FIXTURE;
    const holding = (entry: Record<string, unknown>) => json(listWith([{ entryId: 'e1', names: [a], identifiers: [{ kind: 'serial', value: IDENTIFIERS_OF_THE_FIXTURE[0] }], ...entry }]));
    const refused = [
      makeWatchlistsFolder({ 'f.json': json({ ...fixtureList(), [`${a}`]: b }) }, ['f.json']),
      makeWatchlistsFolder({ 'f.json': holding({ names: Array.from({ length: 21 }, () => a) }) }, ['f.json']),
      makeWatchlistsFolder({ 'f.json': holding({ names: [`${a}${'x'.repeat(260)}`] }) }, ['f.json']),
      makeWatchlistsFolder({ 'f.json': json(listWith([{ entryId: 'e1', names: [a], identifiers: [] }, { entryId: 'e1', names: [b], identifiers: [] }])) }, ['f.json']),
      makeWatchlistsFolder({ 'f.json': holding({ identifiers: [{ kind: 'serial', value: '--' }] }) }, ['f.json']),
      makeWatchlistsFolder({ 'f.json': holding({}) }, [{ file: 'f.json', sha256: sha256Of('another') }]),
      makeWatchlistsFolder({ 'f.json': holding({}), 'g.json': holding({}) }, ['f.json', 'g.json']),
    ];
    for (const folder of refused) {
      const { message } = refusal(folder);
      for (const value of [...NAMES_OF_THE_FIXTURE, ...IDENTIFIERS_OF_THE_FIXTURE]) expect(message).not.toContain(value);
    }
  });

  it('is refused when its checksum differs from its entry, before it is parsed', () => {
    const folder = makeWatchlistsFolder({ 'a-list.json': 'not json at all' }, [{ file: 'a-list.json', sha256: sha256Of('another text') }]);
    const error = refusal(folder);
    expect(error.code).toBe('checksum-mismatch');
    expect(error.message).toContain('a-list.json does not match the SHA-256 in approved-lists.yaml');
  });

  it('is refused when the approval names a file that is not in the folder', () => {
    const folder = makeWatchlistsFolder({}, [{ file: 'absent.json', sha256: sha256Of('x') }]);
    const error = refusal(folder);
    expect(error.code).toBe('file-missing');
    expect(error.message).toContain('absent.json');
  });

  it('is refused when the approved name is a link, which is never followed', () => {
    const folder = makeWatchlistsFolder({ 'real.json': json(fixtureList()) });
    symlinkSync(join(folder, 'real.json'), join(folder, 'linked.json'));
    writeFileSync(join(folder, 'approved-lists.yaml'), approvalText([{ file: 'linked.json', sha256: sha256Of(json(fixtureList())) }]));
    expect(refusal(folder).code).toBe('file-missing');
  });

  it('is refused when the approval file is a link, which is never followed, and not read as absent', () => {
    const folder = makeWatchlistsFolder({ 'real.yaml': approvalText([]) });
    symlinkSync(join(folder, 'real.yaml'), join(folder, 'approved-lists.yaml'));
    const error = refusal(folder);
    expect(error.code).toBe('file-unreadable');
    expect(error.message).toContain('approved-lists.yaml is a link or not a regular file');
  });

  it('is refused when the approval file is a folder', () => {
    const folder = makeWatchlistsFolder({});
    mkdirSync(join(folder, 'approved-lists.yaml'));
    expect(refusal(folder).code).toBe('file-unreadable');
  });

  it.skipIf(process.getuid?.() === 0)('is refused when the approval file cannot be read by this process', () => {
    const folder = makeWatchlistsFolder({ 'approved-lists.yaml': approvalText([]) });
    chmodSync(join(folder, 'approved-lists.yaml'), 0o000);
    expect(refusal(folder).code).toBe('file-unreadable');
  });

  it('is refused when two approved files hold one list ID, naming the list ID', () => {
    const folder = makeWatchlistsFolder({ 'one.json': json(fixtureList('shared-id', 'v1')), 'two.json': json(fixtureList('shared-id', 'v2')) }, ['one.json', 'two.json']);
    const error = refusal(folder);
    expect(error.code).toBe('duplicate-list-id');
    expect(error.message).toContain('shared-id');
  });

  it('is refused as too large before it is read, whatever it holds', () => {
    const folder = makeWatchlistsFolder({ 'big.json': '' }, [{ file: 'big.json', sha256: sha256Of('') }]);
    truncateSync(join(folder, 'big.json'), MAX_LIST_FILE_BYTES + 1);
    const error = refusal(folder);
    expect(error.code).toBe('file-too-large');
    expect(error.message).toContain(`big.json is larger than ${MAX_LIST_FILE_BYTES} bytes`);
  });

  it('is refused when the approval file is too large, before it is parsed', () => {
    const folder = makeWatchlistsFolder({ 'approved-lists.yaml': 'x'.repeat(MAX_APPROVAL_FILE_BYTES + 1) });
    const error = refusal(folder);
    expect(error.code).toBe('file-too-large');
    expect(error.message).toContain(`approved-lists.yaml is larger than ${MAX_APPROVAL_FILE_BYTES} bytes`);
  });

  it.skipIf(process.getuid?.() === 0)('is refused when an approved file cannot be read by this process', () => {
    const folder = makeWatchlistsFolder({ 'closed.json': json(fixtureList()) }, ['closed.json']);
    chmodSync(join(folder, 'closed.json'), 0o000);
    expect(refusal(folder).code).toBe('file-unreadable');
  });

  it('refuses the whole load when one of two approved lists is invalid', () => {
    const folder = makeWatchlistsFolder({ 'good.json': json(fixtureList('good-list')), 'bad.json': 'not json at all' }, ['good.json', 'bad.json']);
    expect(refusal(folder).message).toContain('bad.json');
  });
});

describe('an approved list that is loaded', () => {
  it('is offered with its list ID, version, provenance, SHA-256 and an exact entry count, and no entry', () => {
    const text = json(fixtureList());
    const { registry, ignoredFiles } = loadWatchlists(makeWatchlistsFolder({ 'a-list.json': text }, ['a-list.json']), () => new Date('2026-12-04T10:00:00.000Z'));
    expect(ignoredFiles).toBe(0);
    expect(registry.summaries()).toEqual([
      {
        summary: { listId: 'invented-list', version: 'v1', provenance: { source: 'An invented list for tests', publishedAt: '2026-01-15' }, sha256: sha256Of(text), entryCount: { quality: 'exact', value: 2, scope: 'entries in the list' } },
        loadedAt: '2026-12-04T10:00:00.000Z',
      },
    ]);
    const shown = JSON.stringify(registry.summaries());
    for (const value of [...NAMES_OF_THE_FIXTURE, ...IDENTIFIERS_OF_THE_FIXTURE, 'entries"']) expect(shown).not.toContain(value);
  });

  it('is counted exactly for a generated list of a thousand entries', () => {
    const generated = generateScreeningSet({ seed: 7, entries: 1000, cases: 1 }).list;
    const { registry } = loadWatchlists(makeWatchlistsFolder({ 'generated.json': json(generated) }, ['generated.json']));
    expect(registry.summaries().map((entry) => entry.summary.entryCount)).toEqual([{ quality: 'exact', value: 1000, scope: 'entries in the list' }]);
    expect(registry.entriesOf(generated.listId)?.entries).toHaveLength(1000);
  });

  it('is counted exactly for a generated list of the library maximum, 100000 entries', () => {
    const generated = generateScreeningSet({ seed: 11, entries: 100000, cases: 1 }).list;
    const { registry } = loadWatchlists(makeWatchlistsFolder({ 'maximum.json': json(generated) }, ['maximum.json']));
    expect(registry.summaries()[0]?.summary.entryCount).toEqual({ quality: 'exact', value: 100000, scope: 'entries in the list' });
  }, 30_000);

  it('is offered in list ID order, with a provenance that has no publication date when the file has none', () => {
    const second = fixtureList('b-list', 'v1', { provenance: { source: 'Another invented list' } });
    const { registry } = loadWatchlists(makeWatchlistsFolder({ 'b.json': json(second), 'a.json': json(fixtureList('a-list')) }, ['b.json', 'a.json']));
    expect(registry.summaries().map((entry) => entry.summary.listId)).toEqual(['a-list', 'b-list']);
    expect(registry.summaries()[1]?.summary.provenance).toEqual({ source: 'Another invented list' });
  });

  it('leaves a list file with no entry in the approval file unread and unoffered, and counts it', () => {
    const folder = makeWatchlistsFolder({ 'approved.json': json(fixtureList('approved-list')), 'other.json': json(fixtureList('other-list')), 'broken.json': 'not json at all' }, ['approved.json']);
    const { registry, ignoredFiles } = loadWatchlists(folder);
    expect(registry.summaries().map((entry) => entry.summary.listId)).toEqual(['approved-list']);
    expect(registry.entriesOf('other-list')).toBeUndefined();
    expect(ignoredFiles).toBe(2);
  });

  it('offers nothing from a folder with no approval file, and counts every list file as ignored', () => {
    const { registry, ignoredFiles } = loadWatchlists(makeWatchlistsFolder({ 'a-list.json': json(fixtureList()) }));
    expect(registry.summaries()).toEqual([]);
    expect(ignoredFiles).toBe(1);
  });

  it('is held by a registry that has two readers and no mutator, and whose returned values cannot be changed', () => {
    const { registry } = loadWatchlists(makeWatchlistsFolder({ 'a-list.json': json(fixtureList()) }, ['a-list.json']));
    expect(Object.keys(registry).sort()).toEqual(['entriesOf', 'summaries']);
    expect(Object.isFrozen(registry)).toBe(true);
    const [first] = registry.summaries();
    expect(() => Object.assign(first?.summary ?? {}, { version: 'v9' })).toThrow(TypeError);
    expect(Object.isFrozen(registry.summaries())).toBe(true);
    const list = registry.entriesOf('invented-list');
    expect(Object.isFrozen(list?.entries)).toBe(true);
    expect(() => Object.assign(list?.entries[0] ?? {}, { names: [] })).toThrow(TypeError);
    expect(registry.summaries()[0]?.summary.version).toBe('v1');
    expect(registry.entriesOf('invented-list')?.entries).toHaveLength(2);
  });
});

describe('an update of a list', () => {
  const v1 = json(fixtureList('invented-list', 'v1'));
  const v2 = json(fixtureList('invented-list', 'v2', { entries: [{ entryId: 'n1', names: ['Zorvak Leindel'], identifiers: [] }] }));

  it('offers the new version of the list ID after a restart, and nothing of the old one is reachable', () => {
    const folder = makeWatchlistsFolder({ 'a-list.json': v1 }, ['a-list.json']);
    expect(loadWatchlists(folder).registry.summaries()[0]?.summary.version).toBe('v1');
    writeFileSync(join(folder, 'a-list.json'), v2);
    writeFileSync(join(folder, 'approved-lists.yaml'), approvalText([{ file: 'a-list.json', sha256: sha256Of(v2) }]));
    const { registry } = loadWatchlists(folder);
    expect(registry.summaries().map((entry) => entry.summary.version)).toEqual(['v2']);
    expect(registry.summaries()[0]?.summary.sha256).toBe(sha256Of(v2));
    const reachable = JSON.stringify(registry.entriesOf('invented-list'));
    for (const value of [...NAMES_OF_THE_FIXTURE, ...IDENTIFIERS_OF_THE_FIXTURE]) expect(reachable).not.toContain(value);
  });

  it('is refused when the approval names the new checksum and the file is still the old one', () => {
    const folder = makeWatchlistsFolder({ 'a-list.json': v1 }, [{ file: 'a-list.json', sha256: sha256Of(v2) }]);
    expect(refusal(folder).code).toBe('checksum-mismatch');
  });

  it('is refused when the file is the new one and the approval still names the old checksum', () => {
    const folder = makeWatchlistsFolder({ 'a-list.json': v2 }, [{ file: 'a-list.json', sha256: sha256Of(v1) }]);
    expect(refusal(folder).code).toBe('checksum-mismatch');
  });

  it('stops offering a list that the approval no longer names', () => {
    const folder = makeWatchlistsFolder({ 'a-list.json': v1, 'b-list.json': json(fixtureList('b-list')) }, ['a-list.json', 'b-list.json']);
    expect(loadWatchlists(folder).registry.summaries()).toHaveLength(2);
    writeFileSync(join(folder, 'approved-lists.yaml'), approvalText([{ file: 'a-list.json', sha256: sha256Of(v1) }]));
    const { registry, ignoredFiles } = loadWatchlists(folder);
    expect(registry.summaries().map((entry) => entry.summary.listId)).toEqual(['invented-list']);
    expect(registry.entriesOf('b-list')).toBeUndefined();
    expect(ignoredFiles).toBe(1);
  });

  it('changes nothing in a loaded registry when the files change on disk afterwards', () => {
    const folder = makeWatchlistsFolder({ 'a-list.json': v1 }, ['a-list.json']);
    const { registry } = loadWatchlists(folder);
    const before = JSON.stringify(registry.summaries());
    writeFileSync(join(folder, 'a-list.json'), v2);
    writeFileSync(join(folder, 'approved-lists.yaml'), approvalText([{ file: 'a-list.json', sha256: sha256Of(v2) }]));
    writeFileSync(join(folder, 'extra.json'), v1);
    expect(JSON.stringify(registry.summaries())).toBe(before);
    expect(registry.entriesOf('invented-list')?.version).toBe('v1');
  });
});
