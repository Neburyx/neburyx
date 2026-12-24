import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROUTE_RULES } from '../../../services/api/src/audit/route-rules.js';

// Sharing an investigation with another person is not built, so no case can show that a share shows only what its reader may see.
// When a route or a table of shares appears these fail: the register then needs those cases.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const migrations = ['services/api/migrations', 'ee/migrations'].flatMap((directory) => readdirSync(join(root, directory)).filter((file) => file.endsWith('.sql')).map((file) => readFileSync(join(root, directory, file), 'utf8')));

const shareRoutes = (routes: readonly string[]) => routes.filter((route) => /\/(shares?|sharing)(\/|$)/.test(route));
const shareTables = (sql: readonly string[]) => sql.flatMap((text) => [...text.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?(?:\w+"?\."?)?(\w*share\w*)/gi)].map((match) => match[1] ?? ''));

const registered = Object.keys(ROUTE_RULES);

describe('shares', () => {
  it('have no route', () => {
    expect(registered.length).toBeGreaterThan(80);
    expect(shareRoutes(registered)).toEqual([]);
  });

  it('have no table', () => {
    expect(migrations.length).toBeGreaterThan(50);
    expect(shareTables(migrations)).toEqual([]);
  });

  it('would be found', () => {
    expect(shareRoutes(['POST /v1/investigations/:id/shares', 'GET /v1/sharing', 'POST /v1/templates/shared-nodes/run'])).toEqual(['POST /v1/investigations/:id/shares', 'GET /v1/sharing']);
    expect(shareTables(['CREATE TABLE investigation_shares (id uuid);', 'create table if not exists "public"."shares" (id uuid);', 'CREATE INDEX shared_patterns ON saved_patterns (id);'])).toEqual(['investigation_shares', 'shares']);
  });
});
