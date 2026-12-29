import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { MAX_FILTER_VALUES, MAX_STYLE_LABEL, PII_CLASSES, STYLE_EFFECT_KINDS, STYLE_OPERATORS, STYLE_TONES } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { z } from 'zod';
import { TYPE_RULES_NOT_ENFORCED_MESSAGE } from '../profile/extension.js';
import { DOCS_FOLDER, GUIDE_PATH, guideBlocks, guideTable, guideText, unticked } from '../testing/guide.js';
import { whyNotServed } from '../type-rules/against-record.js';
import { BUDGET_DEFAULTS, budgetsSchema, RANKED_READ_MAX_NEIGHBORS, VALUE_BYTES_CEILING, VALUE_BYTES_DEFAULT, VALUE_BYTES_MINIMUM } from './budgets.js';
import { MappingError } from './diagnostics.js';
import { parseMapping } from './load.js';
import { MAX_EVIDENCE_PACK_RETENTION_DAYS, RETENTION_DEFAULTS, retentionSchema } from './retention.js';
import { mappingFileSchema } from './schema.js';

function unwrap(schema: z.ZodType): z.ZodType {
  let current = schema;
  for (;;) {
    if (current instanceof z.ZodOptional) current = current.unwrap() as z.ZodType;
    else if (current instanceof z.ZodArray) current = current.element as z.ZodType;
    else return current;
  }
}

function child(schema: z.ZodType, key: string): z.ZodType {
  const inner = unwrap(schema);
  if (!(inner instanceof z.ZodObject)) throw new Error('not an object');
  const found = (inner.shape as Record<string, z.ZodType>)[key];
  if (found === undefined) throw new Error(`no key ${key}`);
  return found;
}

function keysOf(schema: z.ZodType): string[] {
  const inner = unwrap(schema);
  if (!(inner instanceof z.ZodObject)) throw new Error('not an object');
  return Object.keys(inner.shape as Record<string, unknown>);
}

const SOURCE = child(mappingFileSchema, 'sources');
const ENTITY = child(SOURCE, 'entities');
const DEMO_CASE = child(SOURCE, 'demo_case');
const RELATIONSHIP = child(SOURCE, 'relationships');

const TABLES: readonly (readonly [string, z.ZodType])[] = [
  ['file', mappingFileSchema],
  ['retention', child(mappingFileSchema, 'retention')],
  ['ai', child(mappingFileSchema, 'ai')],
  ['sign-in', child(mappingFileSchema, 'auth')],
  ['sso', child(child(mappingFileSchema, 'auth'), 'sso')],
  ['links', child(mappingFileSchema, 'links')],
  ['source', SOURCE],
  ['auth', child(SOURCE, 'auth')],
  ['vocabulary', child(SOURCE, 'vocabulary')],
  ['demo_case', DEMO_CASE],
  ['demo_case.entity', child(DEMO_CASE, 'entity')],
  ['entity', ENTITY],
  ['display', child(ENTITY, 'display')],
  ['degree', child(ENTITY, 'degree')],
  ['screening', child(ENTITY, 'screening')],
  ['screening.identifier', child(child(ENTITY, 'screening'), 'identifiers')],
  ['relationship', RELATIONSHIP],
  ['analysis', child(RELATIONSHIP, 'analysis')],
  ['derived', child(SOURCE, 'derived')],
  ['pattern', child(SOURCE, 'patterns')],
];

describe('the examples in the guide', () => {
  const yamlBlocks = guideBlocks().filter((block) => block.info === 'yaml');
  const invalidBlocks = guideBlocks().filter((block) => block.info === 'yaml invalid');

  it('are there', () => {
    expect(yamlBlocks.length).toBeGreaterThanOrEqual(5);
    expect(invalidBlocks.length).toBeGreaterThanOrEqual(1);
  });

  it.each(yamlBlocks.map((block) => [`${block.heading} (line ${block.line})`, block] as const))('load: %s', (_name, block) => {
    expect(() => parseMapping(block.text, 'neburyx.yaml')).not.toThrow();
  });

  it.each(invalidBlocks.map((block) => [`${block.heading} (line ${block.line})`, block] as const))('are refused with the message the guide quotes: %s', (_name, block) => {
    let message = '';
    try {
      parseMapping(block.text, 'neburyx.yaml');
    } catch (error) {
      expect(error).toBeInstanceOf(MappingError);
      message = error instanceof Error ? (error.message.split('\n')[1] ?? '').trim() : '';
    }
    expect(message).not.toBe('');
    const quoted = guideBlocks().find((candidate) => candidate.marker === 'message: anchor');
    expect(quoted?.text.trim()).toBe(message);
  });
});

describe('rules that hide types, in the guide and the configuration page', () => {
  const pages = [guideText(), readFileSync(resolve(DOCS_FOLDER, 'configuration.md'), 'utf8')] as const;
  const example = guideBlocks().find((block) => block.info === 'yaml' && block.text.includes('hidden_types'))?.text ?? '';
  interface Example {
    auth?: unknown;
    server?: unknown;
    sources: { hidden_types: unknown; entities: { type: string }[] }[];
  }
  const changed = (change: (file: Example, types: string[]) => void): string => {
    const file = parse(example) as Example;
    change(file, (file.sources[0]?.entities ?? []).map((entity) => entity.type));
    return stringify(file);
  };
  const rule = (hidden: (types: string[]) => unknown): string =>
    changed((file, types) => {
      const [source] = file.sources;
      if (source !== undefined) source.hidden_types = hidden(types);
    });

  const faults: readonly (readonly [string, string])[] = [
    ['is not a role: use administrator, investigator or viewer', rule(() => ({ owner: { entities: [] } }))],
    ['is not a key of a rule: use entities or relationships', rule(() => ({ viewer: { nodes: [] } }))],
    ['must be a map of roles', rule(() => null)],
    ['must be a map with entities or relationships', rule(() => ({ viewer: [] }))],
    ['must be a list of type names', rule(() => ({ viewer: { entities: 'one' } }))],
    ["names a type this source's mapping does not declare", rule(() => ({ viewer: { entities: ['not-declared'] } }))],
    ['is listed twice', rule((types) => ({ viewer: { entities: [types[0], types[0]] } }))],
    ['leaves this role no entity type to see (a type that shares a label with a hidden one is hidden too); revoke the grant instead', rule((types) => ({ viewer: { entities: types } }))],
    ['needs a sign-in mode: set auth.mode, or remove the rule', changed((file) => {
      delete file.auth;
      delete file.server;
    })],
  ];

  const documented = (message: string): void => {
    for (const page of pages) expect(page).toContain(`| \`${message}\` |`);
  };

  it.each(faults)('give the message of a file the product refuses: %s', (message, text) => {
    expect(() => parseMapping(text, 'neburyx.yaml')).toThrow(message);
    documented(message);
  });

  it('give the message of a policy that cannot enforce a rule, and of a record that does not allow the start', () => {
    documented(TYPE_RULES_NOT_ENFORCED_MESSAGE);
    const mapping = parseMapping(example, 'neburyx.yaml');
    documented((whyNotServed(mapping, {}) ?? '').replace('source my-graph ', 'source <id> '));
    documented(whyNotServed(mapping, undefined) ?? '');
  });

  it('name the key and the roles', () => {
    for (const page of pages) for (const word of ['hidden_types', 'administrator', 'investigator', 'viewer']) expect(page).toContain(`\`${word}\``);
  });
});

describe('the identity provider in the guide', () => {
  it('names the address to register at the provider', () => {
    expect(guideText()).toContain('`<public URL>/v1/auth/oidc/callback`');
    expect(guideText()).toContain('`<public URL>/signin` as the sign-out return address');
  });

  it.each(['A configured name matches a group exactly, letter case and spaces included.', 'A person in groups of several roles gets the highest, administrator above investigator above viewer.', 'The provider must be set up to put the groups in the ID token'])('says: %s', (sentence) => {
    expect(guideText()).toContain(sentence);
  });
});

describe('the guide holds no query text', () => {
  it('has no cypher block and no line that starts like a statement', () => {
    expect(guideBlocks().filter((block) => block.info.toLowerCase() === 'cypher')).toEqual([]);
    const offending = guideText().split('\n').map((line, index) => [index + 1, line] as const).filter(([, line]) => /^\s*(MATCH|CREATE|MERGE|CALL|RETURN|SHOW)\b/.test(line));
    expect(offending).toEqual([]);
  });
});

describe('the key tables', () => {
  it.each(TABLES.map(([name, schema]) => [name, schema] as const))('list exactly the keys the product accepts: %s', (name, schema) => {
    const listed = guideTable(`keys: ${name}`).map((row) => unticked(row[0] ?? ''));
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual(keysOf(schema).sort());
  });

  it('list the object form of a pii entry and its five classes', () => {
    const rows = guideTable('keys: pii');
    expect(rows.map((row) => unticked(row[0] ?? ''))).toEqual(['property', 'class']);
    const classRow = rows[1]?.join(' ') ?? '';
    expect(PII_CLASSES).toHaveLength(5);
    for (const piiClass of PII_CLASSES) {
      expect(classRow).toContain(`\`${piiClass}\``);
      const text = `sources:\n  - id: a\n    uri: "neo4j://graph.example.test"\n    database: neo4j\n    auth: { kind: basic, username_env: U, password_env: P }\n    entities:\n      - { type: t, label: T, stable_id: i, pii: [{ property: p, class: ${piiClass} }] }\n`;
      expect(() => parseMapping(text, 'neburyx.yaml')).not.toThrow();
    }
    const extra = `sources:\n  - id: a\n    uri: "neo4j://graph.example.test"\n    database: neo4j\n    auth: { kind: basic, username_env: U, password_env: P }\n    entities:\n      - { type: t, label: T, stable_id: i, pii: [{ property: p, class: name, other: x }] }\n`;
    expect(() => parseMapping(extra, 'neburyx.yaml')).toThrow(MappingError);
  });

  it('marks required only the keys the product requires', () => {
    for (const [name, schema] of TABLES) {
      const inner = unwrap(schema);
      if (!(inner instanceof z.ZodObject)) throw new Error('not an object');
      const shape = inner.shape as Record<string, z.ZodType>;
      for (const row of guideTable(`keys: ${name}`)) {
        const key = unticked(row[0] ?? '');
        const optional = shape[key]?.safeParse(undefined).success === true;
        expect([name, key, row[1]]).toEqual([name, key, optional ? 'no' : 'yes']);
      }
    }
  });
});

describe('the retention table', () => {
  const KEYS: Readonly<Record<string, keyof typeof RETENTION_DEFAULTS | undefined>> = {
    deleted_investigations_days: 'deletedInvestigationsDays',
    exports_days: 'exportsDays',
    evidence_packs_days: undefined,
  };

  it('states the range and the default of each key as the product has them', () => {
    expect(guideText()).toContain('a whole number of days from 1 to 365');
    const rows = guideTable('keys: retention');
    expect(rows.map((row) => unticked(row[0] ?? '')).sort()).toEqual(Object.keys(KEYS).sort());
    for (const row of rows) {
      const key = unticked(row[0] ?? '');
      const field = KEYS[key];
      if (!(key in KEYS)) throw new Error(`no retention key ${key}`);
      const top = field === undefined ? MAX_EVIDENCE_PACK_RETENTION_DAYS : 365;
      if (field === undefined) expect(row[2]).toContain('There is no default');
      else expect(Number(/The default is (\d+)/.exec(row[2] ?? '')?.[1])).toBe(RETENTION_DEFAULTS[field]);
      for (const days of [1, top]) expect(retentionSchema.safeParse({ [key]: days }).success).toBe(true);
      for (const days of [0, top + 1, 1.5]) expect(retentionSchema.safeParse({ [key]: days }).success).toBe(false);
    }
  });
});

describe('the budgets table', () => {
  const CAMEL: Readonly<Record<string, keyof typeof BUDGET_DEFAULTS | 'rankedReadMaxNeighbors'>> = {
    timeout_ms: 'timeoutMs',
    max_page: 'maxPage',
    default_page: 'defaultPage',
    max_hops: 'maxHops',
    path_results_cap: 'pathResultsCap',
    user_concurrency: 'userConcurrency',
    source_concurrency: 'sourceConcurrency',
    queue_wait_ms: 'queueWaitMs',
    breaker_failures: 'breakerFailures',
    breaker_window_ms: 'breakerWindowMs',
    breaker_cooldown_ms: 'breakerCooldownMs',
    heavy_op_threshold: 'heavyOpThreshold',
    ranked_read_max_neighbors: 'rankedReadMaxNeighbors',
    requests_per_minute: 'requestsPerMinute',
    max_value_bytes: 'maxValueBytes',
  };
  const accepts = (key: string, value: number): boolean => budgetsSchema.safeParse({ [key]: value }).success;
  const rows = guideTable('budgets');

  it('lists every key of the schema', () => {
    expect(rows.map((row) => unticked(row[0] ?? '')).sort()).toEqual(keysOf(budgetsSchema).sort());
  });

  it.each(rows.map((row) => [unticked(row[0] ?? ''), row] as const))('gives the minimum, ceiling and default the code holds: %s', (key, row) => {
    const minimum = Number(row[1]);
    expect(accepts(key, minimum)).toBe(true);
    expect(accepts(key, minimum - 1)).toBe(false);
    if (row[2] === 'no ceiling') {
      expect(accepts(key, 2 ** 40)).toBe(true);
    } else {
      const ceiling = Number(row[2]);
      expect(accepts(key, ceiling)).toBe(true);
      expect(accepts(key, ceiling + 1)).toBe(false);
    }
    const name = CAMEL[key];
    expect(name).toBeDefined();
    expect(Number(row[3])).toBe(name === undefined ? Number.NaN : name === 'rankedReadMaxNeighbors' ? RANKED_READ_MAX_NEIGHBORS : BUDGET_DEFAULTS[name]);
  });

  it('gives the value byte bound the minimum, ceiling and default the code holds, the default below the ceiling', () => {
    const row = rows.find((candidate) => unticked(candidate[0] ?? '') === 'max_value_bytes');
    expect(row?.slice(1, 4).map(Number)).toEqual([VALUE_BYTES_MINIMUM, VALUE_BYTES_CEILING, VALUE_BYTES_DEFAULT]);
    expect(VALUE_BYTES_DEFAULT).toBeLessThan(VALUE_BYTES_CEILING);
  });

  it('says a mapping may set a value up to the ceiling, and where the default and the ceiling of the value byte bound come from', () => {
    const text = guideText();
    const section = text.slice(text.indexOf('### The budgets'), text.indexOf('<!-- budgets -->'));
    expect(section).toContain('A mapping may set a value up to the ceiling, never above it;');
    expect(text).not.toContain('may only lower');
    expect(text).not.toContain('may only be lowered');
    const sentence = section.split('\n').find((line) => line.startsWith('`max_value_bytes`')) ?? '';
    expect(sentence).toContain(`is ${VALUE_BYTES_DEFAULT} bytes unless the mapping sets it, and may be set up to ${VALUE_BYTES_CEILING}: the default covers`);
    expect(sentence).toContain('Its minimum is the size of the full mask');
  });
});

describe('the links in the guide', () => {
  const slug = (heading: string): string => heading.toLowerCase().replace(/[^a-z0-9 -]/g, '').trim().replace(/ /g, '-');
  const anchorsOf = (path: string): string[] => readFileSync(path, 'utf8').split('\n').filter((line) => /^#{1,6} /.test(line)).map((line) => slug(line.replace(/^#+ /, '')));
  const links = [...guideText().matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1] ?? '').filter((target) => !/^[a-z]+:/.test(target));

  it('are there', () => {
    expect(links.length).toBeGreaterThan(5);
  });

  it.each(links.map((target) => [target] as const))('resolve: %s', (target) => {
    const [file = '', anchor] = target.split('#');
    const path = file === '' ? GUIDE_PATH : resolve(dirname(GUIDE_PATH), file);
    expect(existsSync(path)).toBe(true);
    if (anchor !== undefined) expect(anchorsOf(path)).toContain(anchor);
  });

  it('start from the docs folder', () => {
    expect(GUIDE_PATH.startsWith(DOCS_FOLDER)).toBe(true);
  });
});

describe('the style rules section of the guide', () => {
  const text = guideText();
  const section = text.slice(text.indexOf('### Style rules'), text.indexOf('### The budgets'));

  it('is there, and its example rules load', () => {
    expect(section.length).toBeGreaterThan(500);
    const block = guideBlocks().find((candidate) => candidate.heading === 'Style rules' && candidate.info === 'yaml');
    expect(block).toBeDefined();
    const loaded = parseMapping(block?.text ?? '', 'neburyx.yaml').sources[0];
    expect(loaded?.styleRules.map((rule) => rule.id)).toEqual(['held-purchase', 'large-purchase']);
  });

  it('names every operator, effect kind and tone the product accepts, and the limits it checks', () => {
    for (const word of [...STYLE_OPERATORS, ...STYLE_EFFECT_KINDS, ...STYLE_TONES]) expect(section, word).toContain(`\`${word}\``);
    expect(section).toContain(`at most ${MAX_STYLE_LABEL} characters`);
    expect(section).toContain(`1 to ${MAX_FILTER_VALUES} values`);
  });

  it('has the anchor the legend links to', () => {
    expect(text).toMatch(/^### Style rules$/m);
  });
});
