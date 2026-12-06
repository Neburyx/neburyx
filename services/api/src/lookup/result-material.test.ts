import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LookupResult } from '@neburyx-kit/contracts';
import { LOOKUP_MAX_STRING_CHARACTERS, lookupSendResponseSchema, type GraphEdge, type GraphNode, type LookupSendResponse } from '@neburyx/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { shownItems } from './result-text.js';

type Found = Extract<LookupResult, { status: 'found' }>;
const found = (...data: Record<string, unknown>[]): Found => ({ status: 'found', items: data.map((entry) => ({ data: entry, provenance: { provider: 'outside-one', retrievedAt: '2026-12-04T10:00:00.000Z' } })) }) as Found;

describe('the result as plain text', () => {
  it('shows every item numbered, structured data as indented key and value lines, with the origin and no reference to evidence or to the graph', () => {
    const items = shownItems(found({ name: 'A', nested: { rating: 'low', tags: ['x', 'y'] } }, { other: 1, flag: true, none: null }));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ number: 1, of: 2, origin: 'external', provenance: { provider: 'outside-one' }, truncated: [] });
    expect(items[0]?.lines).toEqual([
      { indent: 0, text: 'name: A' },
      { indent: 0, text: 'nested:' },
      { indent: 1, text: 'rating: low' },
      { indent: 1, text: 'tags:' },
      { indent: 2, text: 'x' },
      { indent: 2, text: 'y' },
    ]);
    expect(items[0]?.rows).toEqual([
      { indent: 0, label: 'name', value: 'A' },
      { indent: 0, label: 'nested', value: '' },
      { indent: 1, label: 'rating', value: 'low' },
      { indent: 1, label: 'tags', value: '' },
      { indent: 2, label: '', value: 'x' },
      { indent: 2, label: '', value: 'y' },
    ]);
    expect(items[1]).toMatchObject({ number: 2, of: 2 });
    expect(items[1]?.lines.map((line) => line.text)).toEqual(['other: 1', 'flag: true', 'none: null']);
    for (const item of items) {
      expect(Object.keys(item).sort()).toEqual(['lines', 'number', 'of', 'origin', 'provenance', 'rows', 'truncated']);
      expect(JSON.stringify(item)).not.toMatch(/evidenceRef|stableId|sourceId|entityType/);
    }
  });

  it('keeps a key that holds the separator, a numeric key and a value that looks like a key apart from each other in the rows', () => {
    const [item] = shownItems(found({ 'Registry: status': 'open', '2026': 'filed', note: 'a: b' }));
    expect(item?.rows).toEqual([
      { indent: 0, label: '2026', value: 'filed' },
      { indent: 0, label: 'Registry: status', value: 'open' },
      { indent: 0, label: 'note', value: 'a: b' },
    ]);
  });

  it('builds the flat lines from the sanitized rows, so a key or a value that is only control characters still passes the contract', () => {
    for (const data of [{ name: '\t' }, { '\t': 'x' }, { '\t': '\n' }, { nested: { '\t': { a: 'b' } } }]) {
      const items = shownItems(found(data));
      const base = { outcome: 'found', destination: { id: 'outside-one', label: 'Outside one', host: 'lookup.example.test' }, retrievedAt: '2026-12-04T10:00:00.000Z', sizeBytes: 1, dispatched: 'yes', parameterNames: ['a'], items };
      expect(lookupSendResponseSchema.safeParse(base).success, JSON.stringify(data)).toBe(true);
    }
  });

  it('cuts a string at 2,000 characters and names the cut value', () => {
    const [item] = shownItems(found({ short: 'ok', long: 'x'.repeat(2500) }));
    expect(item?.truncated).toEqual(['long']);
    expect(item?.lines[1]?.text).toBe(`long: ${'x'.repeat(2000)}`);
    expect(item?.lines[0]?.text).toBe('short: ok');
  });

  it('shows a list as plain lines under its key, with no number, and names the key that holds a cut entry of it', () => {
    const [item] = shownItems(found({ Officers: ['Alex', { role: 'director', name: 'Sam' }, 'y'.repeat(2500)] }));
    expect(item?.rows.map((row) => [row.indent, row.label, row.value === 'y'.repeat(2000) ? 'cut' : row.value])).toEqual([
      [0, 'Officers', ''],
      [1, '', 'Alex'],
      [2, 'role', 'director'],
      [2, 'name', 'Sam'],
      [1, '', 'cut'],
    ]);
    expect(item?.truncated).toEqual(['Officers']);
  });

  it('removes control and direction characters from keys and values, and renders no markup and makes no link', () => {
    const hostile = 'a\u0000b\u001bc\u202ed\u2066e\u2028f\u0085g';
    const [item] = shownItems(found({ [`k${'\u202e'}ey`]: hostile, html: '<a href="https://evil.test">x</a>', md: '[click](https://evil.test) <script>run()</script>' }));
    const text = item?.lines.map((line) => line.text).join('\n') ?? '';
    expect(text).toContain('key: abcdefg');
    expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u);
    expect(text).toContain('<a href="https://evil.test">x</a>');
    expect(text).toContain('[click](https://evil.test) <script>run()</script>');
    expect(item?.lines.every((line) => typeof line.text === 'string' && Object.keys(line).sort().join() === 'indent,text')).toBe(true);
  });

  it('shows deep nesting only to a depth and says that more is not shown', () => {
    let deep: Record<string, unknown> = { leaf: 'v' };
    for (let level = 0; level < 10; level += 1) deep = { next: deep };
    const [item] = shownItems(found(deep));
    expect(Math.max(...(item?.lines.map((line) => line.indent) ?? [0]))).toBeLessThanOrEqual(6);
    expect(item?.lines.some((line) => line.text.includes('more values are not shown'))).toBe(true);
  });

  it('is a response the contract accepts, and a response of an item without origin external is refused', () => {
    const items = shownItems(found({ a: 'b' }));
    const base = { outcome: 'found', destination: { id: 'outside-one', label: 'Outside one', host: 'lookup.example.test' }, retrievedAt: '2026-12-04T10:00:00.000Z', sizeBytes: 12, dispatched: 'yes', parameterNames: ['a'], items };
    expect(lookupSendResponseSchema.safeParse(base).success).toBe(true);
    expect(lookupSendResponseSchema.safeParse({ ...base, items: [{ ...items[0], origin: 'graph' }] }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, items: [{ ...items[0], evidenceRef: 'e1' }] }).success).toBe(false);
  });
});

describe('the result is not evidence and not model context', () => {
  it('cannot be assigned to a node, an edge or any element of the graph', () => {
    expectTypeOf<LookupSendResponse>().not.toMatchTypeOf<GraphNode>();
    expectTypeOf<LookupSendResponse>().not.toMatchTypeOf<GraphEdge>();
    expectTypeOf<NonNullable<LookupSendResponse['items']>[number]>().not.toMatchTypeOf<GraphNode>();
    expectTypeOf<NonNullable<LookupSendResponse['items']>[number]>().not.toMatchTypeOf<{ evidenceRefs: string[] }>();
  });

  const here = dirname(fileURLToPath(import.meta.url));
  const eeRoot = resolve(here, '../../../../ee');
  const sourcesOf = (folder: string): string[] =>
    readdirSync(folder).flatMap((name) => {
      if (name === 'node_modules' || name === 'dist') return [];
      const path = join(folder, name);
      if (statSync(path).isDirectory()) return sourcesOf(path);
      return /\.(ts|md|txt|json)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
    });

  it('is named by no file of the Assistant, the case summary, the tool allowlist or the tool policy, and no tool offers a lookup', () => {
    const files = ['ask', 'assistant-agent', 'ai-runtime'].flatMap((name) => sourcesOf(join(eeRoot, name)));
    expect(files.length).toBeGreaterThan(20);
    const named = files.filter((file) => /lookupSend|LookupSend|\/v1\/lookup|external-lookup|outside lookup|lookup\/send|lookup\/prepare/.test(readFileSync(file, 'utf8')));
    expect(named).toEqual([]);
    const allowlist = readFileSync(join(eeRoot, 'ask/src/testing/tool-allowlist.ts'), 'utf8');
    expect(allowlist).not.toMatch(/outside|external|lookup-send|lookup_send/);
  });

  it('is held by no route that returns a stored result: the lookup routes are the three and none is a read of a past send', () => {
    const app = readFileSync(join(here, '../app.ts'), 'utf8');
    const lookupRoutes = [...app.matchAll(/app\.(get|post|put|delete)\(\s*'(\/v1\/lookup\/[^']*)'/g)].map((match) => `${match[1]?.toUpperCase()} ${match[2]}`);
    expect(lookupRoutes.sort()).toEqual(['GET /v1/lookup/destinations', 'POST /v1/lookup/deny', 'POST /v1/lookup/prepare', 'POST /v1/lookup/send']);
  });
});

describe('the cut of a string', () => {
  it('is the limit the contract exports, which the web client names in its cut marker', () => {
    expect(LOOKUP_MAX_STRING_CHARACTERS).toBe(2000);
    const [item] = shownItems(found({ long: 'x'.repeat(LOOKUP_MAX_STRING_CHARACTERS + 1) }));
    expect(item?.lines[0]?.text).toBe(`long: ${'x'.repeat(LOOKUP_MAX_STRING_CHARACTERS)}`);
  });
});
