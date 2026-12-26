import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSeq, LineCounter, parse as parseYaml, parseDocument, stringify } from 'yaml';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { baseSource, expectRefused, fileOf, firstSource, issuesOf, load, REFUSED_MARKER, REFUSED_YAML, styleRuleOf, type Json } from '../testing/mapping.js';
import { MappingError } from './diagnostics.js';
import { loadMappingFile, MAX_MAPPING_BYTES, parseMapping } from './load.js';
import { nodeProblems } from './subset.js';
import { SSO_PROVIDER } from '../testing/sign-in-mapping.js';
import { USER_BASED } from '../testing/totp-key.js';
import { effectiveRulesOf, typeRestrictionsIn } from './type-rules.js';

const folder = mkdtempSync(join(tmpdir(), 'mapping-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('loading a mapping file', () => {
  it('names the path of a file that cannot be read', () => {
    const missing = join(folder, 'missing.yaml');
    expect(() => loadMappingFile(missing)).toThrow(MappingError);
    expect(() => loadMappingFile(missing)).toThrow(missing);
  });

  it('reads a file from disk', () => {
    const file = join(folder, 'neburyx.yaml');
    writeFileSync(file, fileOf(baseSource()));
    expect(loadMappingFile(file).sources).toHaveLength(1);
  });

  it('names the line and column of a YAML syntax error', () => {
    const issues = issuesOf('sources:\n  - id: demo\n   bad: indent\n');
    expect(issues[0]?.line).toBeGreaterThan(0);
    expect(issues[0]?.column).toBeGreaterThan(0);
    expect(issues[0]?.reason).toContain('is not valid YAML');
  });

  it('refuses a key that appears twice', () => {
    expect(issuesOf('sources: []\nsources: []\n')[0]?.reason).toContain('is not valid YAML');
  });

  it('refuses a file larger than the size limit', () => {
    expect(() => parseMapping(' '.repeat(MAX_MAPPING_BYTES + 1), 'neburyx.yaml')).toThrow('larger than');
  });

  it('refuses an empty file', () => {
    expect(issuesOf('')[0]?.path).toBe('');
  });

  it('accepts a file that lists no sources', () => {
    expect(parseMapping('sources: []\n', 'neburyx.yaml').sources).toEqual([]);
  });
});

describe('a minimal mapping', () => {
  it('fills every default from the entity type, label and stable ID alone', () => {
    const source = firstSource(load(baseSource({ relationships: undefined })));
    const [entity] = source.entities;
    expect(entity).toMatchObject({
      type: 'node_a',
      label: 'NodeA',
      stableId: 'id',
      title: '{id}',
      titleProperties: ['id'],
      search: [],
      reference: [],
      pii: [],
      filterable: [],
      display: { icon: 'generic', keyProperties: ['id'] },
    });
    expect(source.synthetic).toBe(false);
    expect(source.relationships).toEqual([]);
    expect(source.derived).toEqual([]);
    expect(source.styleRules).toEqual([]);
  });

  it('holds the environment variable names and never reads their values', () => {
    const before = process.env['DEMO_PASSWORD'];
    process.env['DEMO_PASSWORD'] = 'unit-test-secret-value';
    try {
      const source = firstSource(load(baseSource()));
      expect(source.auth).toEqual({ usernameEnv: 'DEMO_USER', passwordEnv: 'DEMO_PASSWORD' });
      expect(JSON.stringify(source)).not.toContain('unit-test-secret-value');
    } finally {
      if (before === undefined) delete process.env['DEMO_PASSWORD'];
      else process.env['DEMO_PASSWORD'] = before;
    }
  });
});

describe('unknown keys', () => {
  it('names an unknown key at the top level', () => {
    const text = `${fileOf(baseSource())}extra: 1\n`;
    expect(issuesOf(text).map((issue) => issue.path)).toContain('extra');
  });

  it('names an unknown key in a source with its position', () => {
    const issue = expectRefused(baseSource({ colour: 'blue' }), 'sources[0].colour', 'is not a known key');
    expect(issue.line).toBeGreaterThan(0);
  });

  it('names an unknown key in an entity', () => {
    expectRefused(
      baseSource({ entities: [{ type: 'node_a', label: 'NodeA', stable_id: 'id', labell: 'x' }] }),
      'sources[0].entities[0].labell',
      'is not a known key',
    );
  });

  it.each([
    ['auth', { auth: { kind: 'basic', username_env: 'U', password_env: 'P', extra: true } }, 'sources[0].auth.extra'],
    ['display', { entities: [{ type: 'a', label: 'A', stable_id: 'id', display: { icon: 'generic', shape: 'x' } }] }, 'sources[0].entities[0].display.shape'],
    ['budgets', { budgets: { timeout_ms: 100, speed: 1 } }, 'sources[0].budgets.speed'],
    ['relationship', { relationships: [{ type: 'L', from: 'node_a', to: 'node_b', weight: 1 }] }, 'sources[0].relationships[0].weight'],
    ['derived rule', { derived: [{ id: 'r', from: 'node_a', to: 'node_a', via: ['LINKS', 'node_b', 'LINKS'], rule_version: 1, note: 'x' }] }, 'sources[0].derived[0].note'],
    ['preset', { patterns: [{ id: 'p', name: 'P', template: 'shared-attribute', bind: {}, note: 'x' }] }, 'sources[0].patterns[0].note'],
    ['vocabulary', { vocabulary: { case_ref: 'Ref', other: 'x' } }, 'sources[0].vocabulary.other'],
  ])('names an unknown key inside %s', (_name, overrides, path) => {
    expectRefused(baseSource(overrides), path, 'is not a known key');
  });
});

describe('duplicate sources', () => {
  it('names a source ID that appears twice', () => {
    const issues = issuesOf(fileOf(baseSource(), baseSource()));
    expect(issues.some((issue) => issue.path === 'sources[1].id' && issue.reason.includes('demo'))).toBe(true);
  });
});

describe('required keys and shapes', () => {
  it.each([
    ['a missing uri', { uri: undefined }, 'sources[0].uri', 'is required'],
    ['a missing database', { database: undefined }, 'sources[0].database', 'is required'],
    ['a missing auth block', { auth: undefined }, 'sources[0].auth', 'is required'],
    ['entities that is not a list', { entities: 'none' }, 'sources[0].entities', 'must be array'],
    ['an empty entity list', { entities: [] }, 'sources[0].entities', 'must not be empty'],
    ['a missing stable ID', { entities: [{ type: 'a', label: 'A' }] }, 'sources[0].entities[0].stable_id', 'is required'],
    ['a stable ID of the wrong type', { entities: [{ type: 'a', label: 'A', stable_id: 4 }] }, 'sources[0].entities[0].stable_id', 'must be string'],
    ['search of the wrong type', { entities: [{ type: 'a', label: 'A', stable_id: 'id', search: 'id' }] }, 'sources[0].entities[0].search', 'must be array'],
    ['synthetic of the wrong type', { synthetic: 'yes' }, 'sources[0].synthetic', 'must be boolean'],
    ['an id with spaces', { id: 'bad id' }, 'sources[0].id', 'invalid format'],
  ])('names %s', (_name, overrides, path, reason) => {
    expectRefused(baseSource(overrides), path, reason);
  });

  it('refuses a file whose sources is not a list', () => {
    expect(issuesOf('sources: nope\n')[0]?.path).toBe('sources');
  });

  it('refuses a file that has no sources key', () => {
    expect(issuesOf('other: 1\n').map((issue) => issue.path)).toContain('sources');
  });
});

describe('the message of a refused mapping', () => {
  it('never repeats a uri, a credential name or any free-text value', () => {
    const source = baseSource({
      uri: 'neo4j+s://user:hunter2@secret-host.example.test:7687',
      auth: { kind: 'basic', username_env: 'SECRET_USER_VAR', password_env: 'bad value' },
      database: 'private-database-name',
      colour: 'blue-value',
    });
    let message = '';
    try {
      load(source);
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toContain('invalid mapping neburyx.yaml');
    for (const secret of ['hunter2', 'secret-host', 'SECRET_USER_VAR', 'bad value', 'private-database-name', 'blue-value']) {
      expect(message).not.toContain(secret);
    }
  });

  it('shows at most ten problems and counts the rest', () => {
    const entities = Array.from({ length: 14 }, (_unused, index) => ({ type: `t${index}`, label: 'L', stable_id: 'id', icon: 'x' }));
    let message = '';
    try {
      load(baseSource({ entities }));
    } catch (error) {
      message = error instanceof Error ? error.message : '';
    }
    expect(message).toContain('and 4 more');
  });
});

describe('the accepted YAML subset', () => {
  it.each(REFUSED_YAML)('refuses %s with its place and without its value', (_name, text, reason) => {
    const issues = issuesOf(text);
    expect(issues.some((issue) => issue.reason.includes(reason))).toBe(true);
    expect(issues.some((issue) => issue.reason.includes(reason) && (issue.line ?? 0) > 0 && (issue.column ?? 0) > 0)).toBe(true);
    expect(JSON.stringify(issues)).not.toContain(REFUSED_MARKER);
  });

  it('accepts flow and block mappings, sequences, the three string styles and comments', () => {
    const text = [
      '# comment',
      'sources:',
      '  - id: demo # trailing comment',
      "    uri: 'neo4j+s://graph.example.test:7687'",
      '    database: "neo4j"',
      '    auth: {kind: basic, username_env: DEMO_USER, password_env: DEMO_PASSWORD}',
      '    entities:',
      '      - {type: node_a, label: NodeA, stable_id: id, search: [name, code]}',
      '      - type: node_b',
      '        label: NodeB',
      '        stable_id: key',
      '',
    ].join('\n');
    expect(parseMapping(text, 'neburyx.yaml').sources[0]?.entities).toHaveLength(2);
  });

  it('accepts a full mapping that uses every section', () => {
    const source = baseSource({
      synthetic: true,
      budgets: { max_hops: 3 },
      vocabulary: { case_ref: 'Referral' },
      derived: [{ id: 'shared', from: 'node_a', to: 'node_a', via: ['LINKS', 'node_b', 'LINKS'], rule_version: 1 }],
      patterns: [{ id: 'p', name: 'P', template: 'shared-attribute', bind: { anchor: 'node_a', attribute: 'node_b', via: 'LINKS' } }],
      style_rules: [styleRuleOf({ when: { property: 'id', op: 'in', value: ['a', 'b'] } })],
    });
    expect(parseMapping(fileOf(source), 'neburyx.yaml').sources).toHaveLength(1);
  });
});

describe('hostile input', () => {
  it('reports a flood of aliases as a mapping problem, not a crash', () => {
    const anchors = Array.from({ length: 200 }, () => '*a').join(', ');
    const text = `${fileOf(baseSource())}    style_rules: [&a [1], ${anchors}]\n`;
    expect(issuesOf(text).some((issue) => issue.reason.includes('uses an alias'))).toBe(true);
  });

  it('reports very deep nesting instead of crashing', () => {
    const text = `${fileOf(baseSource())}    style_rules: ${'['.repeat(100_000)}${']'.repeat(100_000)}\n`;
    expect(issuesOf(text).length).toBeGreaterThan(0);
  });

  it('reads at most the size limit from disk and refuses a larger file', () => {
    const file = join(folder, 'huge.yaml');
    writeFileSync(file, `# ${'x'.repeat(MAX_MAPPING_BYTES + 10)}\nsources: []\n`);
    expect(() => loadMappingFile(file)).toThrow('larger than');
  });

  it('names the path of a directory that is not a file', () => {
    expect(() => loadMappingFile(folder)).toThrow(folder);
  });

  it('refuses a key that is a number or a flag', () => {
    expect(issuesOf(`${fileOf(baseSource())}    1: x\n`).some((issue) => issue.reason === 'has a key that is not text')).toBe(true);
  });

  it('does not emit a parser warning for a collection key', () => {
    const warn = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    try {
      issuesOf(`${fileOf(baseSource())}    ? {uri: x}\n    : x\n`);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('reports hostile top-level and nested keys by name and pollutes nothing', () => {
    const text = `${fileOf(baseSource())}    __proto__: {polluted: yes}\n    constructor: {prototype: {polluted: yes}}\n`;
    const paths = issuesOf(text).map((issue) => issue.path);
    expect(paths).toContain('sources[0].__proto__');
    expect(paths).toContain('sources[0].constructor');
    expect(issuesOf(text).find((issue) => issue.path === 'sources[0].constructor')?.context).toBe('source demo');
    expect(Reflect.get({}, 'polluted')).toBeUndefined();
    expect(Reflect.get(Object.prototype, 'polluted')).toBeUndefined();
  });
});

describe('the node allowlist', () => {
  it('refuses a node type it does not list, with no value', () => {
    const problems = nodeProblems({ kind: 'unlisted', value: 'SUPPLIED_MARKER' }, new LineCounter());
    expect(problems).toHaveLength(1);
    expect(problems[0]?.line).toBeUndefined();
    expect(problems[0]?.reason).toBe('uses a construct a mapping does not allow');
    expect(JSON.stringify(problems)).not.toContain('SUPPLIED_MARKER');
  });

  it('gives the place of an unlisted node type when it has a range', () => {
    const lines = new LineCounter();
    lines.addNewLine(0);
    lines.addNewLine(10);
    const problems = nodeProblems({ range: [12, 13, 13] }, lines);
    expect(problems[0]).toMatchObject({ line: 2, column: 3 });
  });

  it('refuses an unlisted node type nested inside a sequence', () => {
    const document = parseDocument('[1]', { lineCounter: new LineCounter() });
    if (!isSeq(document.contents)) throw new Error('expected a sequence');
    document.contents.items.push(Object.assign(Object.create(null), { odd: true }));
    expect(nodeProblems(document.contents, new LineCounter()).some((problem) => problem.reason.includes('construct'))).toBe(true);
  });

  it('accepts a declaration of YAML 1.2', () => {
    expect(parseMapping(`%YAML 1.2\n---\n${fileOf(baseSource())}`, 'neburyx.yaml').sources).toHaveLength(1);
  });
});

describe('the auth section', () => {
  const withAuth = (auth: unknown): string => `auth: ${JSON.stringify(auth)}\nsources: []\n`;

  it.each([
    ['nothing', undefined],
    ['an empty block', {}],
    ['a name with no mode', { organization: 'Example Organization' }],
    ['user_based', { mode: 'user_based' }],
    ['user_based with a name of 300 characters', { mode: 'user_based', organization: 'x'.repeat(300) }],
  ])('accepts %s', (_what, auth) => {
    expect(parseMapping(auth === undefined ? 'sources: []\n' : withAuth(auth), 'neburyx.yaml').auth).toEqual(auth);
  });

  const provider = (issuer: string) => ({ mode: 'sso', sso: { ...SSO_PROVIDER, issuer } });

  it('keeps the claim name and the roles as they are written, up to their bounds', () => {
    const roles = { administrator: ['a'], investigator: Array.from({ length: 100 }, (_, index) => `group-${index}`), viewer: ['𝔤'.repeat(255), ' Spaced Name '] };

    expect(parseMapping(withAuth({ mode: 'sso', sso: { ...SSO_PROVIDER, groups_claim: 'memberOf', roles } }), 'neburyx.yaml').auth).toMatchObject({ sso: { groupsClaim: 'memberOf', roles } });
  });

  it('keeps the listed scopes as they are written', () => {
    const scopes = ['groups', 'urn:example:scope', 'openid'];

    expect(parseMapping(withAuth({ mode: 'sso', sso: { ...SSO_PROVIDER, scopes } }), 'neburyx.yaml').auth).toMatchObject({ sso: { scopes } });
  });

  it.each(['https://id.example.test/tenant/v2.0', 'http://localhost:9400', 'http://127.0.0.1:9400', 'http://[::1]:9400'])('accepts sso with the issuer %s', (issuer) => {
    expect(parseMapping(withAuth(provider(issuer)), 'neburyx.yaml').auth).toEqual({ mode: 'sso', sso: { issuer, clientId: SSO_PROVIDER.client_id, clientSecretEnv: SSO_PROVIDER.client_secret_env } });
  });

  it('keeps a long client ID exactly as written', () => {
    const clientId = `${'x'.repeat(1_000)} %&`;
    expect(parseMapping(withAuth({ mode: 'sso', sso: { ...SSO_PROVIDER, client_id: clientId } }), 'neburyx.yaml').auth).toMatchObject({ sso: { clientId } });
  });

  it.each([
    ['http on another host', 'http://id.example.test'],
    ['a host that only starts like this machine', 'http://127.0.0.1.example.test'],
    ['another scheme', 'ftp://id.example.test'],
    ['a user', 'https://marker-user@id.example.test'],
    ['a password', 'https://:marker-password@id.example.test'],
    ['a query', 'https://id.example.test/?marker=1'],
    ['an empty query', 'https://id.example.test/?'],
    ['a fragment', 'https://id.example.test/#marker'],
    ['no address at all', 'marker words'],
  ])('refuses an issuer with %s, naming the key and not the value', (_what, issuer) => {
    let said = '';
    try {
      parseMapping(withAuth(provider(issuer)), 'neburyx.yaml');
    } catch (error) {
      if (!(error instanceof MappingError)) throw error;
      said = error.message;
    }
    expect(said).toContain('auth.sso.issuer');
    expect(said).not.toContain(issuer);
  });

  it.each([
    ['sso with no provider', { mode: 'sso' }, 'auth.sso'],
    ['an unknown role', { mode: 'sso', sso: { ...SSO_PROVIDER, roles: { 'marker-team': ['viewer'] } } }, 'auth.sso.roles'],
    ['roles that are a list', { mode: 'sso', sso: { ...SSO_PROVIDER, roles: ['marker-team'] } }, 'auth.sso.roles'],
    ['a role whose groups are one name', { mode: 'sso', sso: { ...SSO_PROVIDER, roles: { viewer: 'marker-team' } } }, 'auth.sso.roles.viewer'],
    ['a group that is a number', { mode: 'sso', sso: { ...SSO_PROVIDER, roles: { viewer: [7] } } }, 'auth.sso.roles.viewer[0]'],
    ['101 groups of one role', { mode: 'sso', sso: { ...SSO_PROVIDER, roles: { viewer: Array.from({ length: 101 }, (_, index) => `marker-team-${index}`) } } }, 'auth.sso.roles.viewer'],
    ['a group name of 256 characters', { mode: 'sso', sso: { ...SSO_PROVIDER, roles: { viewer: ['marker-team'.padEnd(256, 'x')] } } }, 'auth.sso.roles.viewer[0]'],
    ['an empty group name', { mode: 'sso', sso: { ...SSO_PROVIDER, roles: { investigator: [''] } } }, 'auth.sso.roles.investigator[0]'],
    ['a standard claim for the groups', { mode: 'sso', sso: { ...SSO_PROVIDER, groups_claim: 'email' } }, 'auth.sso.groups_claim'],
    ['an empty claim name', { mode: 'sso', sso: { ...SSO_PROVIDER, groups_claim: '' } }, 'auth.sso.groups_claim'],
    ['a scope with a space', { mode: 'sso', sso: { ...SSO_PROVIDER, scopes: ['groups offline_access'] } }, 'auth.sso.scopes[0]'],
    ['a scope with a quote', { mode: 'sso', sso: { ...SSO_PROVIDER, scopes: ['groups', '"x"'] } }, 'auth.sso.scopes[1]'],
    ['an empty scope', { mode: 'sso', sso: { ...SSO_PROVIDER, scopes: [''] } }, 'auth.sso.scopes[0]'],
    ['more scopes than are taken', { mode: 'sso', sso: { ...SSO_PROVIDER, scopes: Array.from({ length: 21 }, (_, index) => `scope-${index}`) } }, 'auth.sso.scopes'],
    ['a scope longer than is taken', { mode: 'sso', sso: { ...SSO_PROVIDER, scopes: ['a'.repeat(257)] } }, 'auth.sso.scopes[0]'],
    ['scopes that are not a list', { mode: 'sso', sso: { ...SSO_PROVIDER, scopes: 'groups' } }, 'auth.sso.scopes'],
    ['a provider with no issuer', { mode: 'sso', sso: { ...SSO_PROVIDER, issuer: undefined } }, 'auth.sso.issuer'],
    ['a provider with no client', { mode: 'sso', sso: { ...SSO_PROVIDER, client_id: undefined } }, 'auth.sso.client_id'],
    ['a provider with no secret variable', { mode: 'sso', sso: { ...SSO_PROVIDER, client_secret_env: undefined } }, 'auth.sso.client_secret_env'],
    ['a secret written where a variable is named', { mode: 'sso', sso: { ...SSO_PROVIDER, client_secret_env: 'not a name!' } }, 'auth.sso.client_secret_env'],
    ['a provider with another key', { mode: 'sso', sso: { ...SSO_PROVIDER, client_secret: 'x' } }, 'auth.sso.client_secret'],
    ['a provider with user_based', { mode: 'user_based', sso: SSO_PROVIDER }, 'auth.sso'],
    ['a provider with no mode', { sso: SSO_PROVIDER }, 'auth.sso'],
  ])('refuses %s, naming the key', (_what, auth, said) => {
    let message = '';
    try {
      parseMapping(withAuth(auth), 'neburyx.yaml');
    } catch (error) {
      if (!(error instanceof MappingError)) throw error;
      message = error.message;
    }
    expect(message).toContain(said);
    // a group name of the cases below, wherever it was written
    expect(message).not.toContain('marker-team');
  });

  it.each([
    ['another mode', { mode: 'none' }, 'auth.mode'],
    ['another key', { mode: 'user_based', provider: 'x' }, 'auth.provider'],
    ['an empty name', { organization: '' }, 'auth.organization'],
    ['a name of 301 characters', { organization: 'x'.repeat(301) }, 'auth.organization'],
    ['a name with a line break', { organization: 'a\nb' }, 'auth.organization'],
  ])('refuses %s, naming the setting', (_what, auth, said) => {
    expect(() => parseMapping(withAuth(auth), 'neburyx.yaml')).toThrow(said);
  });
});

describe('hidden_types', () => {
  const PACKS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'domain-packs');
  const ROLE = 'is not a role: use administrator, investigator or viewer';
  const KEY = 'is not a key of a rule: use entities or relationships';
  const ROLES = 'must be a map of roles';
  const LISTS = 'must be a map with entities or relationships';
  const NAMES = 'must be a list of type names';
  const UNDECLARED = "names a type this source's mapping does not declare";
  const TWICE = 'is listed twice';
  const NOTHING_LEFT = 'leaves this role no entity type to see (a type that shares a label with a hidden one is hidden too); revoke the grant instead';
  const SIGN_IN = 'needs a sign-in mode: set auth.mode, or remove the rule';

  const written = (hidden: unknown, overrides: Json = {}, auth: Json = { auth: USER_BASED }): string => stringify({ ...auth, sources: [baseSource({ hidden_types: hidden, ...overrides })] }, { aliasDuplicateObjects: false });
  const rulesOf = (text: string) => Object.values(parseMapping(text, 'neburyx.yaml').typeRules ?? {})[0];

  it('holds the types named for each role, in an order the file does not change', () => {
    const rules = rulesOf(written({ viewer: { entities: ['node_b'], relationships: ['LINKS'] }, investigator: { relationships: ['LINKS'] } }));
    expect(rules).toEqual({ viewer: { entities: ['node_b'], relationships: ['LINKS'] }, investigator: { entities: [], relationships: ['LINKS'] } });
    const three = [{ type: 'node_a', label: 'NodeA', stable_id: 'id' }, { type: 'node_b', label: 'NodeB', stable_id: 'key' }, { type: 'node_c', label: 'NodeC', stable_id: 'id' }];
    expect(rulesOf(written({ viewer: { entities: ['node_c', 'node_b'] } }, { entities: three }))).toEqual(rulesOf(written({ viewer: { entities: ['node_b', 'node_c'] } }, { entities: three })));
  });

  it.each([
    ['no key', undefined],
    ['no role', {}],
    ['a role with no level', { viewer: {} }],
    ['empty lists', { viewer: { entities: [], relationships: [] }, administrator: { entities: [] } }],
  ])('hides nothing with %s, and needs no sign-in mode', (_name, hidden) => {
    expect(rulesOf(written(hidden, {}, {}))).toBeUndefined();
  });

  it('is kept by source ID beside the sources, which and whose hash are as without it', () => {
    const loaded = (hidden: unknown) => parseMapping(written(hidden), 'neburyx.yaml');
    const ruled = loaded({ viewer: { entities: ['node_a'] } });
    expect(ruled.typeRules).toEqual({ demo: { viewer: { entities: ['node_a'], relationships: [] } } });
    expect(ruled.sources).toEqual(loaded(undefined).sources);
  });

  it.each([
    ['a key with no value', null, '', ROLES],
    ['a list', ['node_a'], '', ROLES],
    ['an unknown role', { guest: { entities: ['node_a'] } }, '.guest', ROLE],
    ['a role with no value', { viewer: null }, '.viewer', LISTS],
    ['a role that is a list', { viewer: ['node_a'] }, '.viewer', LISTS],
    ['an unknown key', { viewer: { entity: ['node_a'] } }, '.viewer.entity', KEY],
    ['a level with no value', { viewer: { entities: null } }, '.viewer.entities', NAMES],
    ['a name that is not in a list', { viewer: { entities: 'node_a' } }, '.viewer.entities', NAMES],
    ['a number in a list', { viewer: { relationships: [7] } }, '.viewer.relationships', NAMES],
  ])('refuses %s, naming the key, the source and the line', (_name, hidden, path, reason) => {
    const issues = issuesOf(written(hidden));
    expect(issues).toMatchObject([{ path: `sources[0].hidden_types${path}`, context: 'source demo', reason }]);
    expect(issues[0]?.line).toBeGreaterThan(0);
  });

  it.each([
    ['an entity type the source does not declare', { viewer: { entities: ['node_z'] } }, '.viewer.entities[0]', UNDECLARED],
    ['a relationship type under entities', { viewer: { entities: ['LINKS'] } }, '.viewer.entities[0]', UNDECLARED],
    ['an entity type under relationships', { viewer: { relationships: ['node_a'] } }, '.viewer.relationships[0]', UNDECLARED],
    ['a name in another letter case', { viewer: { entities: ['Node_A'] } }, '.viewer.entities[0]', UNDECLARED],
    ['a name twice', { viewer: { entities: ['node_a', 'node_a'] } }, '.viewer.entities[1]', TWICE],
  ])('refuses %s', (_name, hidden, path, reason) => {
    expect(issuesOf(written(hidden))).toMatchObject([{ path: `sources[0].hidden_types${path}`, context: 'source demo', reason }]);
  });

  it('refuses a rule that leaves a role no entity type, a shared label counted', () => {
    const at = [{ path: 'sources[0].hidden_types.viewer', reason: NOTHING_LEFT }];
    expect(issuesOf(written({ viewer: { entities: ['node_a', 'node_b'] } }))).toMatchObject(at);
    const shared = [{ type: 'node_a', label: 'NodeA', stable_id: 'id' }, { type: 'node_b', label: 'NodeA', stable_id: 'id' }];
    expect(issuesOf(written({ viewer: { entities: ['node_a'] } }, { entities: shared }))).toMatchObject(at);
  });

  it('refuses a rule that hides something where there is no sign-in mode', () => {
    expect(issuesOf(written({ viewer: { entities: ['node_a'] } }, {}, {}))).toMatchObject([{ path: 'sources[0].hidden_types', context: 'source demo', reason: SIGN_IN }]);
  });

  it('answers for a role on a source with every type that shares a label with a named one, and for nothing else', () => {
    const entities = [{ type: 'node_a', label: 'NodeA', stable_id: 'id' }, { type: 'node_b', label: 'Shared', stable_id: 'key' }, { type: 'node_c', label: 'Shared', stable_id: 'id' }];
    const restrictionOf = typeRestrictionsIn(parseMapping(written({ viewer: { entities: ['node_b'], relationships: ['LINKS'] } }, { entities }), 'neburyx.yaml'));
    expect(restrictionOf('demo', 'viewer')).toEqual({ entityTypes: ['node_b', 'node_c'], relationshipTypes: ['LINKS'] });
    expect([restrictionOf('demo', 'investigator'), restrictionOf('demo', 'administrator'), restrictionOf('other', 'viewer'), restrictionOf('constructor', 'viewer')]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('says in one place what a rule hides, the labels included, whatever the order of the file', () => {
    const entities = [{ type: 'node_c', label: 'Shared', stable_id: 'id' }, { type: 'node_b', label: 'Shared', stable_id: 'key' }, { type: 'node_a', label: 'NodeA', stable_id: 'id' }];
    const loaded = parseMapping(written({ viewer: { entities: ['node_b'] } }, { entities }), 'neburyx.yaml');
    expect(effectiveRulesOf(loaded)).toEqual({ demo: { viewer: { entities: ['node_b', 'node_c'], labels: ['Shared'], relationships: [] } } });
    expect(effectiveRulesOf(parseMapping(written(undefined), 'neburyx.yaml'))).toEqual({});
    // of one source where one is named, and nothing for a source the file does not hold
    expect(effectiveRulesOf(loaded, 'demo')).toEqual(effectiveRulesOf(loaded));
    expect(effectiveRulesOf(loaded, 'elsewhere')).toEqual({});
  });

  it.each([
    ['a shape fault', { viewer: { entities: 'node_a' } }, /^\s+entities: node_a$/],
    ['a name the source does not declare', { viewer: { entities: ['node_a', 'node_z'] } }, /^\s+- node_z$/],
  ])('gives the line of the key or name at fault for %s', (_name, hidden, at) => {
    const text = written(hidden);
    const line = text.split('\n').findIndex((each) => at.test(each)) + 1;
    expect(line).toBeGreaterThan(1);
    expect(issuesOf(text)[0]?.line).toBe(line);
  });

  it('reports the faults of one stage together, within the limit', () => {
    expect(issuesOf(written({ viewer: { entities: ['node_z'] }, investigator: { relationships: ['NONE'] } }))).toHaveLength(2);
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`role_${index}`, {}]));
    expect(() => parseMapping(written(many), 'neburyx.yaml')).toThrow('and 2 more');
  });

  it.each(readdirSync(PACKS_ROOT).filter((name) => statSync(join(PACKS_ROOT, name)).isDirectory()))('checks a rule against the mapping of the %s pack', (pack) => {
    const file = join(PACKS_ROOT, pack, 'neburyx.yaml');
    const parsed = parseYaml(readFileSync(file, 'utf8')) as { sources: { entities: { type: string }[] }[] };
    const types = (parsed.sources[0]?.entities ?? []).map((entity) => entity.type);
    const withRule = (named: readonly string[]): string => stringify({ ...parsed, auth: USER_BASED, sources: [{ ...parsed.sources[0], hidden_types: { viewer: { entities: named } } }] }, { aliasDuplicateObjects: false });
    expect(rulesOf(withRule(types.slice(0, 1)))).toEqual({ viewer: { entities: types.slice(0, 1), relationships: [] } });
    expect(issuesOf(withRule(types))).toMatchObject([{ reason: NOTHING_LEFT }]);
  });
});
