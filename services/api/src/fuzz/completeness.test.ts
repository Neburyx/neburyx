import { describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { FUZZ_PATTERN_TEXT, casesOfClosedSet, closedSetOf, patternStatementsOfClosedSet, routesOfClosedSet } from '../testing/fuzz-closed-set.js';
import { communitySeams } from '../seams/community-seams.js';
import { startFuzzRig } from '../testing/fuzz-rig.js';

// a person with no sign-in, whose answers carry no access: the default rig policy is a signed-in person's
const rig = await startFuzzRig({ seams: { policy: communitySeams().policy } });
const closed = await closedSetOf(rig);

/** Routes of the API that the closed set does not build, each with the reason. Every other route under /v1 must be requested by the builder of the closed set. */
export const NOT_IN_THE_CLOSED_SET: Readonly<Record<string, string>> = {
  'GET /v1/auth/sign-in': 'reads no source',
  'GET /v1/admin/audit': 'reads no source: the audit trail',
  'GET /v1/me': 'reads no source',
  'GET /v1/ai/status': 'reads no source',
  'POST /v1/investigations/:id/evidence-packs': 'in this build it refuses before any read; with the evidence code its reads are the shown reader of the exports, covered by the closed set of the reads by references',
  'GET /v1/evidence-packs/status': 'reads no source',
  'GET /v1/evidence-packs/:id': 'reads no source: it reads a stored pack',
  'GET /v1/evidence-packs/:id/download': 'reads no source: it reads a stored pack',
  'GET /v1/evidence-packs': 'reads no source',
  'GET /v1/investigations/:id/evidence-packs': 'reads no source',
  'GET /v1/lookup/destinations': 'reads no source: the destinations the operator configured, held in memory',
  'POST /v1/lookup/prepare': 'reads one entity by reference through the gate; the same one read as the entity lookup, whose cases cover it, and a body with a signed approval and no value of the person',
  'POST /v1/lookup/send': 'carries a signed approval and no value of the person; the source read is the same entity read',
  'POST /v1/lookup/deny': 'reads no source: it carries a signed approval only',
  'GET /v1/watchlists': 'reads no source: the operator\'s approved lists held in memory',
  'GET /v1/admin/ai-data': 'reads no source: what the AI features are configured to use',
  'POST /v1/admin/ai-data/connection-test': 'reads no source: takes no input and calls the configured models',
  'GET /v1/admin/settings': 'reads no source: the console’s switches',
  'PUT /v1/admin/settings/:key': 'reads no source: a switch of the console',
  'GET /v1/me/preferences': 'reads no source',
  'PUT /v1/me/preferences': 'reads no source',
  'GET /v1/admin/policies/limits': 'reads no source: the configured limits',
  'PUT /v1/admin/policies/limits': 'reads no source: saves numbers, each held to its ceiling',
  'GET /v1/sources': 'reads no source: the registry',
  'GET /v1/admin/overview': 'reads no source: the application database',
  'GET /v1/admin/teams': 'reads no source: the application database',
  'GET /v1/admin/teams/:id/members': 'reads no source: the application database',
  'POST /v1/admin/teams': 'reads no source: the application database alone',
  'PUT /v1/admin/teams/:id': 'reads no source: the application database alone',
  'DELETE /v1/admin/teams/:id': 'reads no source: the application database alone',
  'POST /v1/admin/teams/:id/members': 'reads no source: the application database alone',
  'DELETE /v1/admin/teams/:id/members/:userId': 'reads no source: the application database alone',
  'GET /v1/admin/users': 'reads no source: the application database and the registry',
  'GET /v1/admin/invites': 'reads no source: the application database alone',
  'DELETE /v1/admin/invites/:id': 'reads no source: the application database alone',
  'GET /v1/admin/users/:id/grants': 'reads no source: the application database and the registry',
  'PUT /v1/admin/users/:id/grants': 'reads no source: the application database and the registry',
  'PUT /v1/admin/users/:id/role': 'reads no source: the application database alone',
  'POST /v1/admin/users/:id/reset-password': 'reads no source: the application database alone',
  'POST /v1/admin/users/:id/reset-mfa': 'reads no source: the application database alone',
  'POST /v1/admin/users/:id/disable': 'reads no source: the application database alone',
  'POST /v1/admin/users/:id/enable': 'reads no source: the application database alone',
  'POST /v1/admin/users/:id/transfer-investigations': 'reads no source: the application database alone',
  'POST /v1/admin/users': 'reads no source: the application database alone',
  'GET /v1/admin/sources': 'reads no source: the registry and the configuration',
  'GET /v1/sources/:id/profile': 'reads no source: the stored profile',
  'POST /v1/sources/:id/test': 'runs the source tester, which does not go through the gate templates',
  'POST /v1/graph/coverage': 'reads no source: it answers from the references it is given',
  'POST /v1/patterns/validate': 'reads no source: it answers from the mapping and the definition, never from the source',
  'PUT /v1/patterns/:id': 'reads no source: it writes to the application database',
  'DELETE /v1/patterns/:id': 'reads no source: it writes to the application database',
  'GET /v1/patterns': 'reads no source: the application database',
  'POST /v1/patterns': 'reads no source: it stores a validated structure in the application database',
  'POST /v1/patterns/:id/copy': 'reads no source: it copies a stored structure in the application database',
  'POST /v1/patterns/preview': 'reads no source: it answers from the mapping and the definition, never from the source',
  'GET /v1/investigations': 'reads no source: the application database',
  'GET /v1/investigations/:id': 'reads no source: the application database',
  'GET /v1/investigations/:id/oversight': 'reads the application database; only for a person something is hidden from does it check the stored references, through the reference read whose statements POST /v1/graph/read-refs builds here',
  'PUT /v1/investigations/:id/draft': 'reads no source: the application database',
  'PUT /v1/investigations/:id': 'reads no source: the application database',
  'DELETE /v1/investigations/:id': 'reads no source: the application database',
  'POST /v1/investigations/:id/restore': 'reads no source: the application database',
  'POST /v1/investigations/:id/views/:viewId/delete': 'reads no source: the application database',
  'POST /v1/investigations/:id/status': 'reads no source: the application database',
  'POST /v1/investigations/:id/views': 'reads no source: the application database',
  'POST /v1/investigations/:id/views/:viewId/restore': 'reads no source: the application database',
  'GET /v1/views': 'reads no source: the application database',
  'GET /v1/investigations/:id/views': 'reads no source: the application database',
  'PUT /v1/investigations/:id/views/:viewId': 'reads no source: the application database',
};

/** The routes under /v1 that read the source and are not on the list above. */
export function sourceReadingRoutesOf(routes: readonly { readonly method: string; readonly url: string }[], exempt: Readonly<Record<string, string>> = NOT_IN_THE_CLOSED_SET): string[] {
  return routes
    .filter((route) => route.method !== 'HEAD' && route.url.startsWith('/v1'))
    .map((route) => `${route.method} ${route.url}`)
    .filter((key) => !(key in exempt));
}

/** The source-reading routes the set does not build. */
export const missingFrom = (built: ReadonlySet<string>, routes: readonly string[]): string[] => routes.filter((key) => !built.has(key));

const linkedStatements = (statements: ReadonlySet<string>): string[] => [...statements].filter((statement) => statement.includes('cutFirst') && statement.includes('AS isTarget'));
const hasMatching = (statements: readonly string[], test: (statement: string) => boolean): boolean => statements.some(test);

describe('the closed set of the fuzz suite', () => {
  const built = routesOfClosedSet.get(closed) ?? new Set<string>();
  const routes = sourceReadingRoutesOf(registeredRoutesOf(rig.app));

  it('builds a statement set from every route that reads the source, so a new route cannot be left out', () => {
    expect(routes.length).toBeGreaterThan(8);
    expect(missingFrom(built, routes)).toEqual([]);
  });

  it('has each pattern route on the list it belongs to: a route that reads no source is named with its reason, one that reads the source is built, and a route taken out of its list is found', () => {
    const registered = registeredRoutesOf(rig.app).map((route) => `${route.method} ${route.url}`).filter((key) => key.includes('/v1/patterns') && !key.startsWith('HEAD '));
    for (const key of ['POST /v1/patterns/run', 'POST /v1/patterns/validate', 'POST /v1/patterns/preview']) expect(registered, key).toContain(key);
    for (const key of registered) {
      if (key in NOT_IN_THE_CLOSED_SET) {
        expect(NOT_IN_THE_CLOSED_SET[key], key).toEqual(expect.stringContaining('reads no source'));
        expect(built.has(key), `${key} is on the list of routes that read no source and also built`).toBe(false);
        const without = Object.fromEntries(Object.entries(NOT_IN_THE_CLOSED_SET).filter(([entry]) => entry !== key));
        expect(sourceReadingRoutesOf(registeredRoutesOf(rig.app), without)).toContain(key);
      } else {
        expect(built.has(key), `${key} is on no list`).toBe(true);
        expect(missingFrom(new Set([...built].filter((entry) => entry !== key)), routes)).toEqual([key]);
      }
    }
  });

  it('builds the routes of the inspector: the entity read, both forms of the edge read, the source link, derived neighbors and the investigation', () => {
    for (const key of ['GET /v1/entities/:sourceId/:entityType/:stableId', 'GET /v1/edges/:ref', 'GET /v1/source-links/:ref', 'POST /v1/graph/derived-neighbors', 'POST /v1/investigations']) expect(built.has(key), key).toBe(true);
  });

  describe('the pattern runs', () => {
    const linked = linkedStatements(closed);

    it('builds the run route, and the completeness test fails when it is taken out of the set', () => {
      const key = 'POST /v1/templates/:id/run';
      expect(built.has(key)).toBe(true);
      expect(missingFrom(new Set([...built].filter((route) => route !== key)), routes)).toEqual([key]);
    });

    it('builds the pattern run route, its case and a sample of pattern statements for one, two and four steps, bounded, with no request value and accepted by the grammar, none of them in the closed set, and fails when the route or the case is taken out', () => {
      const key = 'POST /v1/patterns/run';
      expect(built.has(key)).toBe(true);
      expect(missingFrom(new Set([...built].filter((route) => route !== key)), routes)).toEqual([key]);
      const cases = casesOfClosedSet.get(closed) ?? new Set<string>();
      expect(cases.has('pattern:run')).toBe(true);
      expect([...closed].filter((statement) => statement.includes('AS paths') && statement.includes('AS cut1'))).toEqual([]);
      const statements = [...(patternStatementsOfClosedSet.get(closed) ?? new Set<string>())];
      expect(statements.length).toBeGreaterThanOrEqual(8);
      expect(statements.some((statement) => !statement.includes('AS cut2'))).toBe(true);
      expect(statements.some((statement) => statement.includes('AS cut2') && !statement.includes('AS cut3'))).toBe(true);
      expect(statements.some((statement) => statement.includes('AS cut4'))).toBe(true);
      expect(statements.some((statement) => statement.includes('coalesce(n.`weight`, false) = true'))).toBe(true);
      expect(statements.some((statement) => statement.includes('AS cut2') && !/, false\) = true/.test(statement))).toBe(true);
      for (const statement of statements) {
        expect(statement).toContain('LIMIT $countCap + 1');
        expect(statement).toContain('LIMIT $limit + 1');
        expect(statement).not.toContain(FUZZ_PATTERN_TEXT);
      }
    });

    it('builds the saved pattern run route and its case, which writes no statement of its own, and fails when the route is taken out', () => {
      const key = 'POST /v1/patterns/:id/run';
      expect(built.has(key)).toBe(true);
      expect(missingFrom(new Set([...built].filter((route) => route !== key)), routes)).toEqual([key]);
      expect((casesOfClosedSet.get(closed) ?? new Set<string>()).has('saved-pattern:run')).toBe(true);
    });

    const sharedProbe = (statements: ReadonlySet<string>): string[] => [...statements].filter((statement) => statement.includes('RETURN matches, anchorBounded, skipped'));
    const linkedProbe = (statements: ReadonlySet<string>): string[] => [...statements].filter((statement) => statement.includes('AS frontierBounded') && statement.includes('AS supernodeSkipped') && statement.includes('count(n) AS matches') || statement.includes('count(x) AS matches'));
    const patternProbe = (statements: ReadonlySet<string>): string[] => [...statements].filter((statement) => statement.includes('AS supernodes') && statement.includes('RETURN matches, ') && statement.includes('LIMIT $countCap + 1 RETURN count(n'));
    const casesBuilt = casesOfClosedSet.get(closed) ?? new Set<string>();
    const CASES = ['shared-attribute:estimate', 'shared-attribute:continue', 'shared-attribute:heavy', 'linked-entities:estimate', 'linked-entities:continue', 'linked-entities:heavy', 'pattern:estimate', 'pattern:continue', 'pattern:heavy'];
    /** What the heavy-operation estimate needs of a closed set: the count statement of each pattern template and a run of each case, so a set without any of them is found. */
    const missingEstimateCases = (statements: ReadonlySet<string>, cases: ReadonlySet<string>): string[] => [
      ...(sharedProbe(statements).length === 0 ? ['the shared-attribute count statement'] : []),
      ...(linkedProbe(statements).length === 0 ? ['the linked-entities count statement'] : []),
      ...(patternProbe(statements).length === 0 ? ['the pattern count statement'] : []),
      ...CASES.filter((name) => !cases.has(name)),
    ];

    it('holds the count statement of each pattern template, bounded and with no request value, and builds each case of the estimate; a set without any of them fails', () => {
      expect(missingEstimateCases(closed, casesBuilt)).toEqual([]);
      for (const statement of [...sharedProbe(closed), ...linkedProbe(closed), ...patternProbe(closed)]) expect(statement).toContain('LIMIT $countCap + 1');
      for (const statement of patternProbe(closed)) expect(statement).not.toContain(FUZZ_PATTERN_TEXT);
      const without = (drop: readonly string[]): ReadonlySet<string> => new Set([...closed].filter((statement) => !drop.includes(statement)));
      expect(missingEstimateCases(without(sharedProbe(closed)), casesBuilt)).toEqual(['the shared-attribute count statement']);
      expect(missingEstimateCases(without(linkedProbe(closed)), casesBuilt)).toEqual(['the linked-entities count statement']);
      expect(missingEstimateCases(without(patternProbe(closed)), casesBuilt)).toEqual(['the pattern count statement']);
      for (const name of CASES) expect(missingEstimateCases(closed, new Set([...casesBuilt].filter((entry) => entry !== name)))).toEqual([name]);
    });

    it('holds statements of the linked-entities template for one hop and for two, in each direction, with and without a window', () => {
      expect(linked.length).toBeGreaterThan(3);
      expect(hasMatching(linked, (statement) => statement.includes('[] AS second'))).toBe(true);
      expect(hasMatching(linked, (statement) => !statement.includes('[] AS second'))).toBe(true);
      expect(hasMatching(linked, (statement) => statement.includes(']->'))).toBe(true);
      expect(hasMatching(linked, (statement) => statement.includes('<-['))).toBe(true);
      expect(hasMatching(linked, (statement) => /\)-\[[^\]]*\]-\(/.test(statement))).toBe(true);
      expect(hasMatching(linked, (statement) => statement.includes('`seenAt`'))).toBe(true);
      expect(hasMatching(linked, (statement) => !statement.includes('`seenAt`'))).toBe(true);
    });
  });

  it('fails when one route is taken out of the set', () => {
    for (const key of routes) {
      const without = new Set([...built].filter((route) => route !== key));
      expect(missingFrom(without, routes), key).toEqual([key]);
    }
  });

  it('fails for a route that is registered and is on no list', () => {
    expect(missingFrom(built, sourceReadingRoutesOf([...registeredRoutesOf(rig.app), { method: 'GET', url: '/v1/new-read/:id' }]))).toEqual(['GET /v1/new-read/:id']);
  });

  it('has a reason for every exempt route, and every exempt route exists', () => {
    const registered = new Set(registeredRoutesOf(rig.app).map((route) => `${route.method} ${route.url}`));
    for (const [key, reason] of Object.entries(NOT_IN_THE_CLOSED_SET)) {
      expect(reason.length, key).toBeGreaterThan(10);
      expect(registered.has(key), key).toBe(true);
    }
  });
});
