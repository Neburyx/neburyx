import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, DEFAULT_EXPORT_DIRECTORY, DEFAULT_HOST, DEFAULT_PORT, parseConfig } from './config.js';

const defaults = { webRoot: '/default/web' };
const DATABASE_URL = 'postgres://app_user:app-secret@db.example.test:5432/neburyx';
const database = { DATABASE_URL };

describe('the watchlists folder setting', () => {
  it('is absent when unset or empty, and is the text as given otherwise, a relative path included, for the start-up check to refuse by name', () => {
    expect(parseConfig(database, defaults).watchlistsFolder).toBeUndefined();
    expect(parseConfig({ ...database, NEBURYX_WATCHLISTS_FOLDER: '' }, defaults).watchlistsFolder).toBeUndefined();
    expect(parseConfig({ ...database, NEBURYX_WATCHLISTS_FOLDER: '/data/watchlists' }, defaults).watchlistsFolder).toBe('/data/watchlists');
    expect(parseConfig({ ...database, NEBURYX_WATCHLISTS_FOLDER: 'lists' }, defaults).watchlistsFolder).toBe('lists');
  });
});

describe('parseConfig', () => {
  it.each(['0', '65536', 'abc', '8080x', '-1', '', '80.5'])('rejects the port %j naming only the key', (port) => {
    const failure = (): unknown => parseConfig({ ...database, NEBURYX_PORT: port }, defaults);
    expect(failure).toThrow(ConfigError);
    expect(failure).toThrow('NEBURYX_PORT');
    if (port.length > 0) expect(failure).not.toThrow(port);
  });

  it.each(['', 'bad host', 'a..b', '-x.example', 'host_name', '999.1.1.1', '1.2.3', 'http://localhost', '::g'])(
    'rejects the host %j naming only the key',
    (host) => {
      const failure = (): unknown => parseConfig({ ...database, NEBURYX_HOST: host }, defaults);
      expect(failure).toThrow('NEBURYX_HOST');
      if (host.length > 0) expect(failure).not.toThrow(host);
    },
  );

  it.each(['localhost', 'api.example.test', '0.0.0.0', '127.0.0.1', '192.168.1.20', '::', '::1', '0:0:0:0:0:0:0:1'])(
    'accepts the host %j',
    (host) => {
      expect(parseConfig({ ...database, NEBURYX_HOST: host }, defaults).host).toBe(host);
    },
  );

  it('reports every invalid key once', () => {
    expect(() => parseConfig({ DATABASE_URL: 'x', NEBURYX_HOST: '', NEBURYX_PORT: 'x', NEBURYX_WEB_ROOT: '' }, defaults)).toThrow(
      'invalid configuration: NEBURYX_HOST, NEBURYX_PORT, NEBURYX_WEB_ROOT, DATABASE_URL',
    );
  });

  it('leaves the mapping path unset by default and resolves it when set', () => {
    expect(parseConfig({ ...database }, defaults).mappingPath).toBeUndefined();
    expect(parseConfig({ ...database, NEBURYX_CONFIG: 'conf/neburyx.yaml' }, defaults).mappingPath).toBe(resolve('conf/neburyx.yaml'));
  });

  it('rejects an empty mapping path naming only the key', () => {
    expect(() => parseConfig({ ...database, NEBURYX_CONFIG: '' }, defaults)).toThrow('NEBURYX_CONFIG');
  });

  it('defaults to the loopback address and port 8080', () => {
    expect(parseConfig({ ...database }, defaults)).toMatchObject({ host: '127.0.0.1', port: 8080, webRoot: '/default/web', databaseUrl: DATABASE_URL });
    expect(DEFAULT_HOST).toBe('127.0.0.1');
    expect(DEFAULT_PORT).toBe(8080);
  });

  it('takes the values from the environment', () => {
    expect(parseConfig({ ...database, NEBURYX_HOST: '0.0.0.0', NEBURYX_PORT: '9000', NEBURYX_WEB_ROOT: '/srv/web' }, defaults)).toEqual({
      host: '0.0.0.0',
      port: 9000,
      webRoot: '/srv/web',
      databaseUrl: DATABASE_URL,
      exportDirectory: DEFAULT_EXPORT_DIRECTORY,
      connectTimeoutMs: 10_000,
      readinessLimitMs: 2000,
      dev: false,
      auditQueueSize: 1000,
      auditRetryLimit: 3,
      auditRetryWaitMs: 500,
      auditWriteTimeoutMs: 5000,
      auditBatchWaitMs: 2,
      auditBatchRows: 64,
      auditSinks: ['postgres'],
      auditRetentionDays: 365,
      auditRetentionPinned: false,
    });
  });

  it('resolves a relative web folder against the working directory', () => {
    expect(parseConfig({ ...database, NEBURYX_WEB_ROOT: 'apps/web/dist' }, defaults).webRoot).toBe(resolve('apps/web/dist'));
  });

  it.each([undefined, '', 'not a url', 'mysql://app@db.example.test/neburyx', 'db.example.test:5432', 'postgres://app:%FF@db.example.test/neburyx', 'postgres://%FF/neburyx'])(
    'rejects DATABASE_URL %j naming only the key',
    (value) => {
      const failure = (): unknown => parseConfig({ DATABASE_URL: value }, defaults);
      expect(failure).toThrow(ConfigError);
      expect(failure).toThrow('invalid configuration: DATABASE_URL');
      if (value) expect(failure).not.toThrow(value);
    },
  );

  it.each(['postgres://app@db.example.test/neburyx', 'postgresql://app:secret@localhost:5432/neburyx?sslmode=require', 'postgres://app:pw@db.example.test/neburyx?application_name=p%25word'])(
    'accepts the DATABASE_URL %j',
    (value) => {
      expect(parseConfig({ DATABASE_URL: value }, defaults).databaseUrl).toBe(value);
    },
  );
});

describe('the cursor key', () => {
  const key = Buffer.alloc(32, 5).toString('base64');

  it('is absent by default', () => {
    expect(parseConfig({ ...database }, defaults).cursorKey).toBeUndefined();
  });

  it.each([
    ['32 bytes in base64', key],
    ['32 bytes in base64 without padding', key.replace(/=+$/, '')],
    ['64 bytes', Buffer.alloc(64, 6).toString('base64')],
  ])('is accepted as %s, and held as bytes', (_name, value) => {
    const parsed = parseConfig({ ...database, NEBURYX_CURSOR_KEY: value }, defaults).cursorKey;
    expect(Buffer.isBuffer(parsed)).toBe(true);
    expect((parsed?.length ?? 0) >= 32).toBe(true);
  });

  it.each([
    ['empty', ''],
    ['31 bytes', Buffer.alloc(31, 5).toString('base64')],
    ['text that is not base64', 'this is not base64 at all, it has spaces and is long enough!'],
    ['the url alphabet', Buffer.from([251, 255, 254, ...Array.from({ length: 29 }, () => 250)]).toString('base64url')],
    ['hex that is too short', '00'.repeat(16)],
    ['padding in the middle', `${key}=${key}`],
    ['a second spelling of the last character', key.slice(0, -2) + 'B='],
    ['32 bytes with one padding character too many', `${key}=`],
    ['33 bytes with padding added that the text does not need', `${Buffer.alloc(33, 5).toString('base64')}==`],
    ['padding where the bytes need none', `${Buffer.alloc(33, 5).toString('base64')}=`],
    ['too much padding for the bytes', `${Buffer.alloc(34, 5).toString('base64')}=`],
  ])('is refused when it is %s, naming only the variable and never the value', (_name, value) => {
    const failure = (): unknown => parseConfig({ ...database, NEBURYX_CURSOR_KEY: value }, defaults);
    expect(failure).toThrow(ConfigError);
    expect(failure).toThrow('invalid configuration: NEBURYX_CURSOR_KEY');
    try {
      failure();
    } catch (error) {
      expect((error as Error).message).toBe('invalid configuration: NEBURYX_CURSOR_KEY');
      if (value.length > 0) expect(JSON.stringify([error, String(error)])).not.toContain(value);
    }
  });

  it('keeps export files in /data/exports unless told otherwise', () => {
    expect(parseConfig({ ...database }, defaults).exportDirectory).toBe(DEFAULT_EXPORT_DIRECTORY);
    expect(parseConfig({ ...database, NEBURYX_EXPORT_DIR: '/srv/exports' }, defaults).exportDirectory).toBe('/srv/exports');
  });

  it.each(['', 'exports', './exports', '../exports'])('rejects the export directory %j, naming only the key', (directory) => {
    const failure = (): unknown => parseConfig({ ...database, NEBURYX_EXPORT_DIR: directory }, defaults);
    expect(failure).toThrow(ConfigError);
    expect(failure).toThrow('NEBURYX_EXPORT_DIR');
    if (directory.length > 0) expect(failure).not.toThrow(directory);
  });
});

describe('the connect limit', () => {
  it('is 10 000 ms by default and takes the value that is set', () => {
    expect(parseConfig({ ...database }, defaults).connectTimeoutMs).toBe(10_000);
    expect(parseConfig({ ...database, NEBURYX_DATABASE_CONNECT_TIMEOUT_MS: '45000' }, defaults).connectTimeoutMs).toBe(45_000);
  });

  it.each(['soon', '999', '120001', '2.5', '-1'])('rejects %j naming only the key', (value) => {
    const failure = (): unknown => parseConfig({ ...database, NEBURYX_DATABASE_CONNECT_TIMEOUT_MS: value }, defaults);
    expect(failure).toThrow('invalid configuration: NEBURYX_DATABASE_CONNECT_TIMEOUT_MS');
    expect(failure).not.toThrow(value);
  });
});

describe('the dev switch', () => {
  it('is off when NEBURYX_DEV is unset or empty, and on only for 1', () => {
    expect(parseConfig({ ...database }, defaults).dev).toBe(false);
    expect(parseConfig({ ...database, NEBURYX_DEV: '' }, defaults).dev).toBe(false);
    expect(parseConfig({ ...database, NEBURYX_DEV: '1' }, defaults).dev).toBe(true);
  });

  it.each(['0', 'true', 'yes', 'on', ' 1', '11'])('refuses %j, naming the variable', (value) => {
    const failure = () => parseConfig({ ...database, NEBURYX_DEV: value }, defaults);
    expect(failure).toThrow('invalid configuration: NEBURYX_DEV');
  });
});

describe('the readiness limit', () => {
  it('is 2 000 ms by default and takes the value that is set', () => {
    expect(parseConfig({ ...database }, defaults).readinessLimitMs).toBe(2000);
    expect(parseConfig({ ...database, NEBURYX_READINESS_LIMIT_MS: '8000' }, defaults).readinessLimitMs).toBe(8000);
  });

  it.each(['soon', '499', '60001', '2.5', '-1'])('rejects %j naming only the key', (value) => {
    const failure = (): unknown => parseConfig({ ...database, NEBURYX_READINESS_LIMIT_MS: value }, defaults);
    expect(failure).toThrow('invalid configuration: NEBURYX_READINESS_LIMIT_MS');
    expect(failure).not.toThrow(value);
  });
});

describe('the audit settings', () => {
  it('take their defaults and the values that are set', () => {
    const config = parseConfig({ ...database }, defaults);
    expect([config.auditQueueSize, config.auditRetryLimit, config.auditRetryWaitMs, config.auditWriteTimeoutMs]).toEqual([1000, 3, 500, 5000]);
    const set = parseConfig({ ...database, NEBURYX_AUDIT_QUEUE_SIZE: '50', NEBURYX_AUDIT_RETRY_LIMIT: '0', NEBURYX_AUDIT_RETRY_WAIT_MS: '20', NEBURYX_AUDIT_WRITE_TIMEOUT_MS: '250' }, defaults);
    expect([set.auditQueueSize, set.auditRetryLimit, set.auditRetryWaitMs, set.auditWriteTimeoutMs]).toEqual([50, 0, 20, 250]);
    expect([config.auditBatchWaitMs, config.auditBatchRows]).toEqual([2, 64]);
    const grouped = parseConfig({ ...database, NEBURYX_AUDIT_BATCH_WAIT_MS: '0', NEBURYX_AUDIT_BATCH_ROWS: '500' }, defaults);
    expect([grouped.auditBatchWaitMs, grouped.auditBatchRows]).toEqual([0, 500]);
  });

  it.each([
    ['NEBURYX_AUDIT_QUEUE_SIZE', ['0', '100001', 'many', '2.5', '-1']],
    ['NEBURYX_AUDIT_RETRY_LIMIT', ['11', 'x', '-1']],
    ['NEBURYX_AUDIT_RETRY_WAIT_MS', ['9', '60001', 'x']],
    ['NEBURYX_AUDIT_WRITE_TIMEOUT_MS', ['99', '60001', 'x']],
    ['NEBURYX_AUDIT_BATCH_WAIT_MS', ['101', '-1', 'x']],
    ['NEBURYX_AUDIT_BATCH_ROWS', ['0', '501', 'x']],
  ])('refuses %s outside its ceiling or not a whole number, naming only the key', (key, values) => {
    for (const value of values) {
      const failure = (): unknown => parseConfig({ ...database, [key]: value }, defaults);
      expect(failure).toThrow(`invalid configuration: ${key}`);
      expect(failure).not.toThrow(`: ${value}`);
    }
  });
});

describe('the chat retention variable', () => {
  it.each([
    [undefined, undefined],
    ['', undefined],
    ['close', 'clear'],
    ['keep', 'keep'],
  ])('reads %j as %j, whatever the AI switches say', (value, rule) => {
    expect(parseConfig({ ...database, NEBURYX_ASSISTANT_ENABLED: 'false', NEBURYX_ASSISTANT_THREAD_RETENTION: value }, defaults).assistantThreadRetention).toBe(rule);
  });

  it.each(['clear', 'Keep', 'forever'])('refuses %j at start, naming only the key', (value) => {
    expect(() => parseConfig({ ...database, NEBURYX_ASSISTANT_THREAD_RETENTION: value }, defaults)).toThrow('invalid configuration: NEBURYX_ASSISTANT_THREAD_RETENTION');
  });
});

describe('the audit retention setting', () => {
  it('takes its default and the value that is set', () => {
    expect(parseConfig({ ...database }, defaults).auditRetentionDays).toBe(365);
    expect(parseConfig({ ...database, NEBURYX_AUDIT_RETENTION_DAYS: '90' }, defaults).auditRetentionDays).toBe(90);
    // set and not empty is a pin, whatever its value; the Compose files pass it through empty when it is left out
    expect(parseConfig({ ...database, NEBURYX_AUDIT_RETENTION_DAYS: '365' }, defaults).auditRetentionPinned).toBe(true);
    expect(parseConfig({ ...database, NEBURYX_AUDIT_RETENTION_DAYS: '' }, defaults).auditRetentionPinned).toBe(false);
  });

  it.each(['89', '2147483648', '1y', '90.5'])('refuses %j at start, sign-in mode or not, naming only the key', (value) => {
    const failure = (): unknown => parseConfig({ ...database, NEBURYX_AUDIT_RETENTION_DAYS: value }, defaults);
    expect(failure).toThrow('invalid configuration: NEBURYX_AUDIT_RETENTION_DAYS');
    expect(failure).not.toThrow(value);
  });
});

describe('the audit sinks setting', () => {
  it('is the built-in store by default and takes a list of known sinks', () => {
    expect(parseConfig({ ...database }, defaults).auditSinks).toEqual(['postgres']);
    expect(parseConfig({ ...database, NEBURYX_AUDIT_SINKS: '' }, defaults).auditSinks).toEqual(['postgres']);
    expect(parseConfig({ ...database, NEBURYX_AUDIT_SINKS: 'postgres' }, defaults).auditSinks).toEqual(['postgres']);
    expect(parseConfig({ ...database, NEBURYX_AUDIT_SINKS: 'postgres, stdout' }, defaults).auditSinks).toEqual(['postgres', 'stdout']);
  });

  it.each(['file', 'Stdout', 'postgres,postgres', 'stdout,', ',', 'syslog,stdout', 'stdout'])('refuses %j naming only the key', (value) => {
    const failure = (): unknown => parseConfig({ ...database, NEBURYX_AUDIT_SINKS: value }, defaults);
    expect(failure).toThrow('invalid configuration: NEBURYX_AUDIT_SINKS');
    expect(failure).not.toThrow(`: ${value}`);
  });
});
