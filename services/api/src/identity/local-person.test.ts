import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE_ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The store's one way to a person: the Community default and the host commands may use it, a handler may not. */
const ALLOWED = ['app-store.ts', 'identity/request-principal.ts', 'profile/mount.ts', 'source-test/command.ts'];

describe('the local person of the store', () => {
  it('is taken only by the default resolver and the host commands, never by a handler', () => {
    const users = readdirSync(SOURCE_ROOT, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.startsWith('testing/'))
      .filter((file) => readFileSync(join(SOURCE_ROOT, file), 'utf8').match(/\blocalPrincipal\b/) !== null)
      .map((file) => relative(SOURCE_ROOT, join(SOURCE_ROOT, file)))
      .sort();
    expect(users).toEqual(ALLOWED);
  });
});
