import type { MappingSource } from './mapping.js';
import { quote, schemaStatements } from './schema.js';
import type { ExportData, Properties } from './validate.js';

export class CypherError extends Error {}

/** Rows in one statement: a script of a few hundred rows stays readable, and a statement stays far below the server's limits. */
const ROWS_PER_STATEMENT = 100;
const DAY_SECONDS = 86_400;

/** Text a Cypher string literal can hold: the backslash, the quote and the line breaks are escaped. */
function text(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
}

/** A number as the driver sends it: a JavaScript number is a float, so a whole number keeps its `.0`. */
function float(value: number): string {
  if (!Number.isFinite(value)) throw new CypherError('a number that is not finite cannot be written as a Cypher literal');
  const written = String(value);
  return /[.e]/i.test(written) ? written : `${written}.0`;
}

/** A name that goes into the script, as a label, a type, a property or a comment: no control character (a line break would end a comment) and no backslash or backtick (either could end or change a quoted name). */
function checked(name: string): string {
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029\\`]/.test(name)) throw new CypherError('a label, type, property or source name holds a control character, a backslash or a backtick, which the script will not write');
  return name;
}

function ident(name: string): string {
  return quote(checked(name));
}

interface Split {
  /** The values that are written as they are. */
  readonly plain: Properties;
  /** Days before the reference day, for each date. */
  readonly days: ReadonlyMap<string, number>;
  /** Seconds before the end of the reference day, for each time. */
  readonly seconds: ReadonlyMap<string, number>;
}

function split(properties: Properties, referenceDay: number): Split {
  const plain: Properties = {};
  const days = new Map<string, number>();
  const seconds = new Map<string, number>();
  const anchor = referenceDay * DAY_SECONDS + (DAY_SECONDS - 1);
  for (const [name, value] of Object.entries(properties)) {
    if (typeof value === 'object' && '$date' in value) days.set(name, referenceDay - Date.parse(`${value.$date}T00:00:00Z`) / 1000 / DAY_SECONDS);
    else if (typeof value === 'object' && '$datetime' in value) seconds.set(name, anchor - Date.parse(value.$datetime) / 1000);
    else plain[name] = value;
  }
  return { plain, days, seconds };
}

/** A property name as Cypher spells it: bare when it is a plain word, between backticks otherwise. */
function key(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : ident(name);
}

function map(entries: readonly (readonly [string, string])[]): string {
  return `{${entries.map(([name, value]) => `${key(name)}: ${value}`).join(', ')}}`;
}

function plainMap(properties: Properties): string {
  return map(
    Object.entries(properties).map(([name, value]): [string, string] => {
      if (typeof value === 'string') return [name, text(value)];
      if (typeof value === 'number') return [name, float(value)];
      if (typeof value === 'boolean') return [name, String(value)];
      if ('$int' in value) return [name, value.$int];
      throw new CypherError('a value that is neither plain nor a date or time was left in a row');
    }),
  );
}

function offsets(entries: ReadonlyMap<string, number>): string {
  return map([...entries].map(([name, value]): [string, string] => [name, String(value)]));
}

/** The row of a node or a relationship: its plain properties `p` and, when it has them, the days `d` and the seconds `s` that its dates and times lie before the reference day. */
function rowOf(properties: Properties, referenceDay: number, front: readonly (readonly [string, string])[] = []): { text: string; days: readonly string[]; seconds: readonly string[] } {
  const parts = split(properties, referenceDay);
  const entries: (readonly [string, string])[] = [...front, ['p', plainMap(parts.plain)]];
  if (parts.days.size > 0) entries.push(['d', offsets(parts.days)]);
  if (parts.seconds.size > 0) entries.push(['s', offsets(parts.seconds)]);
  return { text: `{${entries.map(([name, value]) => `${name}: ${value}`).join(', ')}}`, days: [...parts.days.keys()], seconds: [...parts.seconds.keys()] };
}

/** The statements that turn the offsets of a row back into dates and times of the day the script runs. A property a record lacks keeps the value it has, which is none unless another block of the definition wrote it as a plain value. */
function setTimes(target: string, days: ReadonlySet<string>, seconds: ReadonlySet<string>): string[] {
  return [
    ...[...days].sort().map((name) => `SET ${target}.${key(name)} = CASE WHEN row.d.${key(name)} IS NULL THEN ${target}.${key(name)} ELSE date($now) - duration({days: row.d.${key(name)}}) END`),
    ...[...seconds].sort().map((name) => `SET ${target}.${key(name)} = CASE WHEN row.s.${key(name)} IS NULL THEN ${target}.${key(name)} ELSE $now - duration({seconds: row.s.${key(name)}}) END`),
  ];
}

function chunks<T>(items: readonly T[]): T[][] {
  const result: T[][] = [];
  for (let start = 0; start < items.length; start += ROWS_PER_STATEMENT) result.push(items.slice(start, start + ROWS_PER_STATEMENT));
  return result;
}

/**
 * One script for `cypher-shell` that loads an export into a Neo4j 5 database. It creates the constraints and indexes the mapping needs, then merges every
 * node by its stable ID and every relationship by its stable ID (or, where the mapping has none, by its two ends), so that a second run changes nothing but the
 * dates. A date or time is written as its distance from the reference day and turned back into a date or time of the day the script runs, so the newest record is
 * as new as the run and a question about the last days finds data. The same export gives the same text.
 */
export function cypherScript(data: ExportData, source: MappingSource, referenceDay: number): string {
  // every name of the mapping reaches the script, through the schema statements too, even a property no record carries
  for (const entity of source.entities) for (const name of [entity.type, entity.label, entity.stableId, ...entity.searchable, ...entity.reference]) checked(name);
  for (const relationship of source.relationships) for (const name of [relationship.type, ...(relationship.stableId === undefined ? [] : [relationship.stableId]), ...relationship.evidence, ...(relationship.observedAt === undefined ? [] : [relationship.observedAt])]) checked(name);
  const lines: string[] = [
    '// Synthetic demo data for Neburyx. Every name and number in it is made up.',
    `// Source: ${checked(source.id)}. Seed: ${data.manifest.seed}.`,
    '// Run it with cypher-shell against a Neo4j 5 database. It can be run again: it merges nodes by their stable ID and relationships by their stable ID',
    '// (or by their two ends), so a second run adds nothing, and moves every date and time to the day it runs.',
    '// It writes only nodes and relationships of the labels and types below. Use a database you can afford to write to.',
    '',
    '// The constraints and indexes the mapping and the app need.',
    ...schemaStatements(source).map((statement) => `${statement};`),
    '',
    '// The moment the script runs; every date and time below is a distance from it.',
    ':param now => datetime();',
  ];

  for (const entity of data.entities) {
    const mapped = source.entities.find((candidate) => candidate.type === entity.type);
    if (mapped === undefined) throw new CypherError('the export holds an entity type the mapping does not have');
    const rows = entity.rows.map((row) => rowOf(row, referenceDay));
    const days = new Set(rows.flatMap((row) => row.days));
    const seconds = new Set(rows.flatMap((row) => row.seconds));
    lines.push('', `// ${entity.rows.length} of type ${checked(entity.type)}`);
    for (const batch of chunks(rows)) {
      lines.push(
        'UNWIND [',
        batch.map((row) => row.text).join(',\n'),
        '] AS row',
        `MERGE (n:${ident(entity.label)} {${key(mapped.stableId)}: row.p.${key(mapped.stableId)}})`,
        'SET n += row.p',
        ...setTimes('n', days, seconds),
        ';',
      );
    }
  }

  for (const relationship of data.relationships) {
    const mapped = source.relationships.find((candidate) => candidate.type === relationship.type);
    const from = source.entities.find((entity) => entity.type === mapped?.from);
    const to = source.entities.find((entity) => entity.type === mapped?.to);
    if (mapped === undefined || from === undefined || to === undefined) throw new CypherError('the export holds a relationship type the mapping does not have');
    if (mapped.stableId === undefined) {
      const pairs = new Set<string>();
      for (const row of relationship.rows) {
        const pair = JSON.stringify([row.f, row.t]);
        if (pairs.has(pair)) throw new CypherError(`${relationship.type} has no stable ID and holds two records between the same two nodes, so a second run of the script would not be the same as the first`);
        pairs.add(pair);
      }
    }
    const rows = relationship.rows.map((row) => rowOf(row.p, referenceDay, [['f', text(row.f)], ['t', text(row.t)]]));
    const days = new Set(rows.flatMap((row) => row.days));
    const seconds = new Set(rows.flatMap((row) => row.seconds));
    lines.push('', `// ${relationship.rows.length} of type ${checked(relationship.type)}`);
    for (const batch of chunks(rows)) {
      lines.push(
        'UNWIND [',
        batch.map((row) => row.text).join(',\n'),
        '] AS row',
        `MATCH (a:${ident(from.label)} {${key(from.stableId)}: row.f})`,
        `MATCH (b:${ident(to.label)} {${key(to.stableId)}: row.t})`,
        mapped.stableId === undefined ? `MERGE (a)-[r:${ident(mapped.type)}]->(b)` : `MERGE (a)-[r:${ident(mapped.type)} {${key(mapped.stableId)}: row.p.${key(mapped.stableId)}}]->(b)`,
        'SET r += row.p',
        ...setTimes('r', days, seconds),
        ';',
      );
    }
  }
  return `${lines.join('\n')}\n`;
}
