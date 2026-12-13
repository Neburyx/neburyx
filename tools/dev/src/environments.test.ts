import { describe, expect, it } from 'vitest';
import { aiDecisionEnvironment, apiEnvironment, askEnvironment, assistantEnvironment, AI_FILE_VARIABLES, baseEnvironment, apiOnlyAiEnvironment, connectLimitMs, devEnvironment, limitsEnvironment, lookupEnvironment, migrationEnvironment, summaryEnvironment, webEnvironment } from './environments.js';

const developer = { PATH: '/bin', HOME: '/home/dev', TMPDIR: '/tmp', NODE_ENV: 'development', LANG: 'C', AWS_SECRET_ACCESS_KEY: 'a developer secret', DATABASE_URL: 'postgres://elsewhere', NEBURYX_DB_ADMIN_PASSWORD: 'inherited' };
const cursorKey = Buffer.alloc(32, 3).toString('base64');
const logins = { OWN_USER: 'reader', OWN_PASSWORD: 'a login value' };

describe('the environments of the children', () => {
  it('give every child only a short list of the developer variables', () => {
    expect(Object.keys(baseEnvironment(developer)).sort()).toEqual(['HOME', 'LANG', 'NODE_ENV', 'PATH', 'TMPDIR']);
  });

  it('give migrate the migration URL and the app role and none of the other settings', () => {
    const env = migrationEnvironment(baseEnvironment(developer), 'postgres://migrate', 'neburyx_app', '/m.yaml');
    expect(env['DATABASE_MIGRATION_URL']).toBe('postgres://migrate');
    expect(env['DATABASE_APP_ROLE']).toBe('neburyx_app');
    for (const forbidden of ['DATABASE_URL', 'NEBURYX_CURSOR_KEY', 'NEBURYX_DB_ADMIN_PASSWORD', 'AWS_SECRET_ACCESS_KEY']) expect(env, forbidden).not.toHaveProperty(forbidden);
  });

  it('give migrate the mapping path the API is given, the profile only when one is set, and the API the profile only when one is set', () => {
    const migrate = migrationEnvironment(baseEnvironment(developer), 'postgres://migrate', 'neburyx_app', '/m.yaml', 'enterprise');
    expect(migrate).toMatchObject({ NEBURYX_PROFILE: 'enterprise', NEBURYX_CONFIG: '/m.yaml' });
    const plain = migrationEnvironment(baseEnvironment(developer), 'postgres://migrate', 'neburyx_app', '/m.yaml');
    expect(plain).not.toHaveProperty('NEBURYX_PROFILE');
    expect(plain['NEBURYX_CONFIG']).toBe('/m.yaml');
    const settings = { databaseUrl: 'postgres://app', mappingPath: '/m.yaml', port: 4100, webRoot: '/web', cursorKey, exportDirectory: '/tmp/exports', sourceLogins: logins };
    expect(apiEnvironment(baseEnvironment(developer), { ...settings, profile: 'enterprise' })['NEBURYX_PROFILE']).toBe('enterprise');
    expect(apiEnvironment(baseEnvironment(developer), settings)).not.toHaveProperty('NEBURYX_PROFILE');
  });

  it('give the API the app URL, the loopback address, the cursor key and the logins, and neither the administrator nor the migration password', () => {
    const env = apiEnvironment(baseEnvironment(developer), { databaseUrl: 'postgres://app', mappingPath: '/m.yaml', port: 4100, webRoot: '/web', cursorKey, exportDirectory: '/tmp/exports', sourceLogins: logins });
    expect(env).toMatchObject({ DATABASE_URL: 'postgres://app', NEBURYX_CONFIG: '/m.yaml', NEBURYX_HOST: '127.0.0.1', NEBURYX_PORT: '4100', NEBURYX_WEB_ROOT: '/web', NEBURYX_CURSOR_KEY: cursorKey, NEBURYX_EXPORT_DIR: '/tmp/exports', ...logins });
    const text = JSON.stringify(env);
    for (const forbidden of ['DATABASE_MIGRATION_URL', 'DATABASE_APP_ROLE', 'inherited', 'a developer secret', 'elsewhere']) expect(text, forbidden).not.toContain(forbidden);
  });

  it('keep the loopback binding even when the developer sets another host', () => {
    const env = apiEnvironment(baseEnvironment({ ...developer, NEBURYX_HOST: '0.0.0.0' }), { databaseUrl: 'postgres://app', mappingPath: '/m.yaml', port: 4100, webRoot: '/web', cursorKey, exportDirectory: '/tmp/exports', sourceLogins: logins });
    expect(env['NEBURYX_HOST']).toBe('127.0.0.1');
  });

  it('let none of the logins replace a fixed value', () => {
    const hostile = { OWN_USER: 'reader', DATABASE_URL: 'postgres://other', NEBURYX_CONFIG: '/other.yaml', NEBURYX_HOST: '0.0.0.0' };
    const env = apiEnvironment(baseEnvironment(developer), { databaseUrl: 'postgres://app', mappingPath: '/m.yaml', port: 4100, webRoot: '/web', cursorKey, exportDirectory: '/tmp/exports', sourceLogins: hostile });
    expect(env).toMatchObject({ OWN_USER: 'reader', DATABASE_URL: 'postgres://app', NEBURYX_CONFIG: '/m.yaml', NEBURYX_HOST: '127.0.0.1' });
  });

  it('tell the web dev server where the API is', () => {
    expect(webEnvironment(baseEnvironment(developer), 'http://127.0.0.1:4100')['NEBURYX_DEV_API_URL']).toBe('http://127.0.0.1:4100');
  });

  it('hand on only the two limits of the application database, when they are set', () => {
    expect(limitsEnvironment({ ...developer, NEBURYX_DATABASE_CONNECT_TIMEOUT_MS: '30000', NEBURYX_READINESS_LIMIT_MS: '8000' })).toEqual({ NEBURYX_DATABASE_CONNECT_TIMEOUT_MS: '30000', NEBURYX_READINESS_LIMIT_MS: '8000' });
    expect(limitsEnvironment(developer)).toEqual({});
  });

  it('pick the settings of Ask as they are given, an empty value included, and nothing else', () => {
    const given = { NEBURYX_ASK_PROVIDER: 'anthropic', NEBURYX_ASK_API_KEY_FILE: '/keys/ask', NEBURYX_ASK_MAPPING_FOLDER: '/ask', NEBURYX_ASK_MAX_TOKENS: '' };
    expect(askEnvironment({ ...developer, ...given, NEBURYX_PORT: '1', ANTHROPIC_API_KEY: 'not passed' })).toEqual(given);
    expect(askEnvironment(developer)).toEqual({});
  });

  it('pick the settings of the case summary as they are given, an empty value included, and nothing else', () => {
    const given = { NEBURYX_SUMMARY_MODEL: 'a-model', NEBURYX_SUMMARY_TOKEN_KEY_FILE: '/keys/summary', NEBURYX_SUMMARY_MAX_CALLS: '2', NEBURYX_SUMMARY_MAX_OUTPUT_TOKENS: '3000', NEBURYX_SUMMARY_PROMPT_FILE: '' };
    expect(summaryEnvironment({ ...developer, ...given, NEBURYX_PORT: '1', NEBURYX_ASK_PROVIDER: 'not passed' })).toEqual(given);
    expect(summaryEnvironment(developer)).toEqual({});
  });

  it('picks the dev switch of the API as it is given, and nothing else, so that a reload of the mapping file is on only when the developer sets it', () => {
    expect(devEnvironment({ ...developer, NEBURYX_DEV: '1', NEBURYX_PORT: '1' })).toEqual({ NEBURYX_DEV: '1' });
    expect(devEnvironment({ ...developer, NEBURYX_DEV: '' })).toEqual({ NEBURYX_DEV: '' });
    expect(devEnvironment(developer)).toEqual({});
  });

  it('pick the prompt-cache settings and the AI read-slot share as they are given, an empty value included, and nothing else', () => {
    expect(apiOnlyAiEnvironment({ ...developer, NEBURYX_AI_CACHE: 'off', NEBURYX_AI_CACHE_TTL: '1h', NEBURYX_AI_MAX_SLOT_SHARE: '0.4', NEBURYX_PORT: '1' })).toEqual({ NEBURYX_AI_CACHE: 'off', NEBURYX_AI_CACHE_TTL: '1h', NEBURYX_AI_MAX_SLOT_SHARE: '0.4' });
    expect(apiOnlyAiEnvironment({ ...developer, NEBURYX_AI_CACHE: '' })).toEqual({ NEBURYX_AI_CACHE: '' });
    expect(apiOnlyAiEnvironment(developer)).toEqual({});
  });

  it.each([
    [undefined, 10_000],
    ['45000', 45_000],
    ['soon', 10_000],
  ])('count the connect limit %j as %i ms for the wait', (value, expected) => {
    expect(connectLimitMs({ NEBURYX_DATABASE_CONNECT_TIMEOUT_MS: value })).toBe(expected);
  });

  it('give migrate and the API the same inputs for the AI decision: the key or its file and the three on/off settings, and no other Ask setting', () => {
    const shell = { NEBURYX_ASK_API_KEY: 'k', NEBURYX_ASK_API_KEY_FILE: '/f', NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'on', NEBURYX_ASSISTANT_ENABLED: 'off', NEBURYX_ASK_MAX_TOKENS: '9' };
    expect(aiDecisionEnvironment(shell)).toEqual({ NEBURYX_ASK_API_KEY: 'k', NEBURYX_ASK_API_KEY_FILE: '/f', NEBURYX_ASK_ENABLED: 'off', NEBURYX_SUMMARY_ENABLED: 'on', NEBURYX_ASSISTANT_ENABLED: 'off' });
    expect(askEnvironment(shell)).toMatchObject({ NEBURYX_ASSISTANT_ENABLED: 'off', NEBURYX_ASK_MAX_TOKENS: '9' });
  });

  it('passes the assistant settings, and nothing else, to the API; the AI file may hold only the AI settings', () => {
    const given = { NEBURYX_ASSISTANT_MODEL: 'm', NEBURYX_ASSISTANT_MAX_CALLS: '5', NEBURYX_ASSISTANT_THREAD_RETENTION: 'close', NEBURYX_WATCHLISTS_FOLDER: '/lists' };
    expect(assistantEnvironment({ ...given, NEBURYX_PORT: '1', NEBURYX_ASK_PROVIDER: 'not passed' })).toEqual(given);
    expect(AI_FILE_VARIABLES).toContain('NEBURYX_ASK_API_KEY_FILE');
    expect(AI_FILE_VARIABLES).toContain('NEBURYX_ASSISTANT_ENABLED');
    expect(AI_FILE_VARIABLES).toContain('NEBURYX_WATCHLISTS_FOLDER');
    expect(AI_FILE_VARIABLES.filter((name) => !name.startsWith('NEBURYX_') || /^NEBURYX_(DEV_|DATABASE|CONFIG|HOST|PORT|CURSOR|EXPORT|WEB)/.test(name) && name !== 'NEBURYX_DEV')).toEqual([]);
  });

  it('passes the file of the lookup destinations to the API only when the shell sets it, and nothing else of it', () => {
    expect(lookupEnvironment({ NEBURYX_LOOKUP_CONFIG: '/etc/lookup.yaml', NEBURYX_PORT: '1', LOOKUP_ONE_KEY: 'not passed' })).toEqual({ NEBURYX_LOOKUP_CONFIG: '/etc/lookup.yaml' });
    expect(lookupEnvironment({})).toEqual({});
    expect(lookupEnvironment({ NEBURYX_LOOKUP_CONFIG: '' })).toEqual({});
  });
});
