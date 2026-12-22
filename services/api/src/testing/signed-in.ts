import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { expect } from 'vitest';
import type { StartIo } from '../start.js';
import { fixtureFolder, runInProcess } from './database.js';
import { createIdentityExtension } from './identity-build.js';
import type { TestDatabase, TestPostgres } from './postgres.js';
import { TOTP_ENVIRONMENT, USER_BASED } from './totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));

export interface SignedIn {
  readonly database: TestDatabase;
  /** The settings and the parts of a start that set the user-based sign-in mode. */
  readonly env: Readonly<Record<string, string>>;
  readonly io: Partial<StartIo>;
}

/** A database migrated as an installation with a sign-in mode is, and what starts the application on it. The test removes the fixture folders when it is done. */
export async function signedInDatabase(postgres: TestPostgres): Promise<SignedIn> {
  const file = join(fixtureFolder({}), 'sign-in.yaml');
  writeFileSync(file, stringify({ sources: [], auth: USER_BASED, server: { public_url: 'http://localhost:8080' } }, { aliasDuplicateObjects: false }));
  const env = { NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT };
  const io = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, ...env }, SHIPPED, io);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  return { database, env, io };
}
