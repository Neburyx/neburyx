import type pg from 'pg';
import { z } from 'zod';
import { RULE_ROLES, type EffectiveRules } from '../mapping/type-rules.js';

const names = z.array(z.string());
const sourceRules = z.partialRecord(z.enum(RULE_ROLES), z.strictObject({ entities: names, labels: names, relationships: names }));

/** The rules last recorded, by source; a source with no row has none. A row of another shape fails the read: it is never taken for no rules. */
export async function readRecordedTypeRules(db: pg.Pool | pg.PoolClient): Promise<EffectiveRules> {
  const result = await db.query<{ source_id: string; rules: unknown }>('SELECT source_id, rules FROM recorded_type_rules');
  return Object.fromEntries(result.rows.map((row) => [row.source_id, sourceRules.parse(row.rules)]));
}
