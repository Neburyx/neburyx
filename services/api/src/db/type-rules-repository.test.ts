import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { readRecordedTypeRules, readRecordedTypeRulesIfMade } from './type-rules-repository.js';

const failure = (code: string) => Object.assign(new Error('synthetic failure'), { code });

/** A database whose read of the record fails with `code`, and whose catalog then answers with `tables`, or fails too. */
function database(code: string, tables: readonly unknown[] | Error): { readonly db: pg.Pool; readonly asked: string[] } {
  const asked: string[] = [];
  const db = {
    query(text: string) {
      asked.push(text);
      if (!text.includes('pg_catalog')) return Promise.reject(failure(code));
      return tables instanceof Error ? Promise.reject(tables) : Promise.resolve({ rows: tables });
    },
  } as unknown as pg.Pool;
  return { db, asked };
}

describe('readRecordedTypeRulesIfMade', () => {
  it('answers with none only where the read finds no relation and the catalog has no table', async () => {
    await expect(readRecordedTypeRulesIfMade(database('42P01', []).db, ['demo'])).resolves.toBeUndefined();
  });

  it('throws the read where the table is there and this login does not find it', async () => {
    await expect(readRecordedTypeRulesIfMade(database('42P01', [{}]).db, ['demo'])).rejects.toMatchObject({ code: '42P01' });
  });

  it.each(['42501', '42703', '42883', '57014', 'ECONNREFUSED'])('throws a read that fails with %s without asking the catalog', async (code) => {
    const { db, asked } = database(code, []);
    await expect(readRecordedTypeRulesIfMade(db, ['demo'])).rejects.toMatchObject({ code });
    expect(asked).toHaveLength(1);
  });

  it('throws where the catalog cannot be read either', async () => {
    await expect(readRecordedTypeRulesIfMade(database('42P01', failure('57014')).db, ['demo'])).rejects.toMatchObject({ code: '57014' });
  });

  it('throws a damaged row, and is not taken for no table', async () => {
    const db = { query: () => Promise.resolve({ rows: [{ source_id: 'demo', rules: { viewer: 1 } }] }) } as unknown as pg.Pool;
    await expect(readRecordedTypeRulesIfMade(db, ['demo'])).rejects.toThrow();
  });
});

describe('readRecordedTypeRules', () => {
  it('asks for the rows of the sources it is given only, a fixed number of them at a time', async () => {
    const statements: [string, readonly (readonly string[])[]][] = [];
    const db = { query: (text: string, values: readonly (readonly string[])[]) => (statements.push([text, values]), Promise.resolve({ rows: [] })) } as unknown as pg.Pool;
    const ids = Array.from({ length: 201 }, (_, index) => `source_${index}`);
    await readRecordedTypeRules(db, ids);

    expect(new Set(statements.map(([text]) => text))).toEqual(new Set(['SELECT source_id, rules FROM public.recorded_type_rules WHERE source_id = ANY($1::text[])']));
    expect(statements.map(([, [asked]]) => asked?.length)).toEqual([100, 100, 1]);
    expect(statements.flatMap(([, [asked]]) => asked ?? [])).toEqual(ids);
  });
});
