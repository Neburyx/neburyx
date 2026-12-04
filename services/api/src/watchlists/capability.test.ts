import { parseScreeningList } from '@neburyx-kit/screening';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IDENTIFIERS_OF_THE_FIXTURE, NAMES_OF_THE_FIXTURE, fixtureList } from '../testing/watchlists.js';
import { createWatchlistsCapability } from './capability.js';
import { createWatchlistRegistry } from './registry.js';

const listOf = (listId: string, version: string, overrides = {}) => {
  const parsed = parseScreeningList(fixtureList(listId, version, overrides));
  if (!parsed.ok) throw new Error('the fixture list was refused');
  return { list: parsed.value, sha256: 'a'.repeat(64) };
};
const OTHER_NAMES = ['Tavrel Oshkamin', 'Yelka Dunrovet'];
const second = listOf('second-list', 'v7', { entries: [{ entryId: 'f1', names: [OTHER_NAMES[0], OTHER_NAMES[1]], identifiers: [{ kind: 'badge', value: 'BD-5550101' }] }] });
const registry = createWatchlistRegistry([listOf('invented-list', 'v1'), second], new Date('2026-12-04T10:00:00.000Z'));
const everyValue = [...NAMES_OF_THE_FIXTURE, ...IDENTIFIERS_OF_THE_FIXTURE, ...OTHER_NAMES, 'BD-5550101'];
const capability = (signal: AbortSignal = new AbortController().signal) => createWatchlistsCapability(registry, signal);
const holdsNoValue = (value: unknown, extra: readonly string[] = []): void => {
  const text = JSON.stringify(value).toLowerCase();
  for (const each of [...everyValue, ...extra]) expect(text).not.toContain(each.toLowerCase());
};

afterEach(() => vi.restoreAllMocks());

describe('the lists a capability gives', () => {
  it('names each approved list with its provenance, checksum, exact entry count, load time and identifier kinds, and no entry', () => {
    const lists = capability().lists();
    expect(lists.map((list) => list.listId)).toEqual(['invented-list', 'second-list']);
    expect(lists[0]).toMatchObject({ version: 'v1', sha256: 'a'.repeat(64), loadedAt: '2026-12-04T10:00:00.000Z', entryCount: { quality: 'exact', value: 2 }, identifierKinds: ['serial'] });
    expect(lists[1]).toMatchObject({ identifierKinds: ['badge'], entryCount: { quality: 'exact', value: 1 } });
    holdsNoValue(lists);
  });

  it('gives nothing when no list is approved', () => {
    expect(createWatchlistsCapability(createWatchlistRegistry([], new Date(0)), new AbortController().signal).lists()).toEqual([]);
  });
});

describe('a screening run', () => {
  it('compares against every approved list and no other, and names the matching term by its place, not by its value', () => {
    const outcome = capability().screen({ names: ['Nobody Atall', OTHER_NAMES[0] ?? ''], identifiers: [{ kind: 'serial', value: IDENTIFIERS_OF_THE_FIXTURE[1] ?? '' }] });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.value.matched).toEqual({ quality: 'exact', value: 2, scope: 'input' });
    expect(outcome.value.complete).toBe(true);
    expect(outcome.value.matches.map((match) => [match.listId, match.version, match.entryId, match.term])).toEqual([
      ['invented-list', 'v1', 'e2', { kind: 'identifier', index: 0, identifierKind: 'serial' }],
      ['second-list', 'v7', 'f1', { kind: 'name', index: 1 }],
    ]);
    expect(outcome.value.matches[0]).toMatchObject({ provenance: { source: 'An invented list for tests', publishedAt: '2026-01-15' }, score: 1, reasons: [{ code: 'exact' }], explanation: 'same value after normalization', matcher: { id: 'exact' } });
    holdsNoValue(outcome, ['Nobody Atall']);
  });

  it('finds a name written in another order and says why', () => {
    const outcome = capability().screen({ names: ['Doswick Kelvarin'] });
    expect(outcome.ok && outcome.value.matches[0]).toMatchObject({ entryId: 'e1', reasons: [{ code: 'token-order' }] });
  });

  it('says lower bound, the list it stopped in and an incomplete run when the budget stops it', () => {
    const outcome = capability().screen({ names: ['Nobody Atall'], maxComparisons: 1 });
    expect(outcome.ok && outcome.value).toMatchObject({ complete: false, stoppedIn: 'invented-list', scanned: 1, matched: { quality: 'lowerBound' } });
  });

  it('returns at most the limit of matches and counts the rest', () => {
    const outcome = capability().screen({ names: [NAMES_OF_THE_FIXTURE[0] ?? '', OTHER_NAMES[0] ?? ''], limit: 1 });
    expect(outcome.ok && outcome.value.matches).toHaveLength(1);
    expect(outcome.ok && outcome.value.matched.value).toBe(2);
  });

  it.each([
    ['no terms', {}, 'no-terms'],
    ['more than ten names', { names: Array.from({ length: 11 }, (_v, i) => `name ${i}`) }, 'too-many-terms'],
    ['a name over 256 characters', { names: ['x'.repeat(257)] }, 'term-too-long'],
    ['a name with nothing to compare after normalizing', { names: ['--'] }, 'empty-term'],
    ['a limit of 0', { names: ['a b'], limit: 0 }, 'limit-out-of-range'],
    ['a limit over 100', { names: ['a b'], limit: 101 }, 'limit-out-of-range'],
    ['a budget of 0', { names: ['a b'], maxComparisons: 0 }, 'budget-out-of-range'],
    ['a budget over 50,000,000', { names: ['a b'], maxComparisons: 50_000_001 }, 'budget-out-of-range'],
  ])('refuses %s with the library code, compares nothing and holds no term', (_label, request, code) => {
    const outcome = capability().screen(request);
    expect(outcome).toEqual({ ok: false, code });
  });

  it('holds no term of a refused request, even one that matches a list', () => {
    const outcome = capability().screen({ names: [NAMES_OF_THE_FIXTURE[0] ?? '', ...Array.from({ length: 10 }, (_v, i) => `extra ${i}`)] });
    expect(JSON.stringify(outcome)).toBe('{"ok":false,"code":"too-many-terms"}');
  });
});

describe('a request that is given up', () => {
  it('rejects before any comparison with the reason of the signal', () => {
    const controller = new AbortController();
    controller.abort(new Error('the client gave up'));
    expect(() => capability(controller.signal).screen({ names: [NAMES_OF_THE_FIXTURE[0] ?? ''] })).toThrow('the client gave up');
  });

  it('writes no value to the console and puts none in an error', () => {
    const written: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void written.push(args.map(String).join(' ')));
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => (written.push(String(chunk)), true));
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => (written.push(String(chunk)), true));
    const controller = new AbortController();
    controller.abort();
    let failure = '';
    try {
      capability(controller.signal).screen({ names: [NAMES_OF_THE_FIXTURE[0] ?? ''] });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    capability().screen({ names: [NAMES_OF_THE_FIXTURE[0] ?? ''] });
    capability().screen({ names: ['--'] });
    holdsNoValue([written, failure]);
  });
});
