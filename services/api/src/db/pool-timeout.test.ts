import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));

/** Pools that open no transaction that holds the shared lock of an audit append: the migration login's, and the one that writes only through the audit function. */
const WITHOUT_AUDIT_TRANSACTIONS: readonly string[] = [
  'services/api/src/migrate/run.ts',
  'ee/audit/src/sink.ts',
];

function sourcesUnder(directory: string): readonly string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (name === 'node_modules' || name === 'dist' || name === 'testing') return [];
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('every pool of the application', () => {
  it('sets the idle-in-transaction timeout, unless it opens no transaction that an audit append runs in', () => {
    const roots = [join(ROOT, 'services/api/src'), ...readdirSync(join(ROOT, 'ee')).filter((name) => statSync(join(ROOT, 'ee', name)).isDirectory()).map((name) => join(ROOT, 'ee', name, 'src'))];
    const pools = roots.filter((root) => { try { return statSync(root).isDirectory(); } catch { return false; } }).flatMap(sourcesUnder).filter((file) => /new pg\.Pool\(/.test(readFileSync(file, 'utf8')));
    const unprotected = pools.filter((file) => !readFileSync(file, 'utf8').includes('idle_in_transaction_session_timeout')).map((file) => relative(ROOT, file));
    expect(unprotected.filter((file) => !WITHOUT_AUDIT_TRANSACTIONS.includes(file))).toEqual([]);
    expect(WITHOUT_AUDIT_TRANSACTIONS.filter((file) => !pools.map((pool) => relative(ROOT, pool)).includes(file))).toEqual([]);
  });
});
