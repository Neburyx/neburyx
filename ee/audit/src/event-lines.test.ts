import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EVENT_PAGE_SIZE, eventLinesOf, isoOfMicros } from './event-lines.js';

const row = (index: number) => ({
  id: `0192f000-0000-7000-8000-${String(index).padStart(12, '0')}`,
  at: '2026-03-01T00:00:00.000001Z',
  actor_id: '0192f000-0000-7000-8000-00000000ffff',
  actor_role: null,
  action: 'a',
  result: 'success',
  source_id: null,
  investigation_id: null,
  resource_type: null,
  resource_ref: null,
  trace_id: `t-${index}`,
  detail: null,
});

describe('the reader of the events of a window', () => {
  it('reads a page at a time and carries the last time and id to the next page', async () => {
    const calls: unknown[][] = [];
    const total = EVENT_PAGE_SIZE + 3;
    const client = {
      query: (_text: string, values: unknown[]) => {
        calls.push(values);
        const offset = calls.length === 1 ? 0 : EVENT_PAGE_SIZE;
        const size = calls.length === 1 ? EVENT_PAGE_SIZE : total - EVENT_PAGE_SIZE;
        return Promise.resolve({ rows: Array.from({ length: size }, (_, index) => row(offset + index)) });
      },
    };
    const lines: string[] = [];
    // a stand-in for the driver's client, which answers only the page query
    for await (const line of eventLinesOf(client as never, { startMicros: 0n, endMicros: 1_000_000n })) lines.push(line);
    expect(lines).toHaveLength(total);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(['1970-01-01T00:00:00.000000Z', '1970-01-01T00:00:01.000000Z', null, null]);
    expect(calls[1]?.slice(2)).toEqual([row(0).at, row(EVENT_PAGE_SIZE - 1).id]);
  });

  it('gives a time as UTC with six fraction digits, also for a time before 1970', () => {
    expect(isoOfMicros(1_772_323_200_000_123n)).toBe('2026-03-01T00:00:00.000123Z');
    expect(isoOfMicros(-1n)).toBe('1969-12-31T23:59:59.999999Z');
    expect(isoOfMicros(-1_000_001n)).toBe('1969-12-31T23:59:58.999999Z');
  });

  it('is the one place in this package that reads a page of events', () => {
    const folder = fileURLToPath(new URL('.', import.meta.url));
    const holders = readdirSync(folder)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .filter((name) => /ORDER BY at, id/u.test(readFileSync(join(folder, name), 'utf8')));
    expect(holders).toEqual(['event-lines.ts']);
  });
});
