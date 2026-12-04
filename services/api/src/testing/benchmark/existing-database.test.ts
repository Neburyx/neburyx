import { describe, expect, it } from 'vitest';
import { AppError } from '../../errors.js';
import type { Gate, GateRequest } from '../../gate/types.js';
import { baseSource, firstSource, load } from '../mapping.js';
import { checkedSession, measureExisting, readOnlyStatement, WritingStatementRefused, type ExistingPlan, type ReadSession } from './existing-database.js';
import { ENTITIES, RELATIONSHIPS } from './fixture.js';

const source = firstSource(load(baseSource({ id: 'graph', uri: 'bolt://localhost:7687', database: 'x', auth: { kind: 'basic', username_env: 'U', password_env: 'P' }, entities: ENTITIES, relationships: RELATIONSHIPS })));

const plan: ExistingPlan = { sourceId: 'graph', anchors: [{ entityType: 'hub', stableId: 'hub-1', neighborType: 'leaf', direction: 'both', relTypes: ['LINKED'], size: 170_000 }], ranks: [{ on: 'neighbor', property: 'size', order: 'desc' }] };

function scripted(timeoutOnRank: boolean): { readonly gate: Gate; readonly requests: GateRequest[]; readonly statements: string[]; readonly session: ReadSession } {
  const requests: GateRequest[] = [];
  const statements: string[] = [];
  const gate = {
    run: async (request: GateRequest) => {
      requests.push(request);
      if (timeoutOnRank && typeof request.params === 'object' && request.params !== null && 'rank' in request.params) throw new AppError('QUERY_TIMEOUT');
      return { items: [{ returned: 25 }] };
    },
  } as unknown as Gate;
  return { gate, requests, statements, session: { profile: async (statement) => { statements.push(statement); return 42; } } };
}

describe('the measurement of an existing database', () => {
  it('sends the one read template and profiles reads only, and builds, writes and drops nothing', async () => {
    const rig = scripted(false);
    const cells = await measureExisting({ gate: rig.gate, source, session: rig.session }, plan);
    expect(cells.map((cell) => cell.size)).toEqual([170_000, 170_000, 170_000]);
    expect(new Set(rig.requests.map((request) => request.templateId))).toEqual(new Set(['expand-neighbors']));
    expect(rig.statements.length).toBeGreaterThan(0);
    for (const statement of rig.statements) expect(statement.startsWith('PROFILE MATCH')).toBe(true);
    for (const statement of rig.statements) expect(() => readOnlyStatement(statement)).not.toThrow();
  });

  it('records a read that ends in the transaction timeout as timed out, with no profile and no result', async () => {
    const rig = scripted(true);
    const cells = await measureExisting({ gate: rig.gate, source, session: rig.session }, plan);
    const timedOut = cells.filter((cell) => cell.timedOutAtMs !== undefined);
    expect(timedOut).toHaveLength(2);
    expect(timedOut.every((cell) => cell.dbHits === 0 && cell.result === 0)).toBe(true);
    expect(cells.find((cell) => cell.name.startsWith('no rank'))?.timedOutAtMs).toBeUndefined();
  });

  it('records a profile that does not finish as unrecorded db hits, and goes on', async () => {
    const rig = scripted(false);
    const lines: string[] = [];
    const cells = await measureExisting({ gate: rig.gate, source, session: { profile: async () => { throw new Error('transaction timed out'); } } }, plan, (line) => lines.push(line));
    expect(cells).toHaveLength(3);
    expect(cells.every((cell) => cell.dbHits === 0 && cell.timedOutAtMs === undefined && cell.profileUnfinished === true)).toBe(true);
    expect(lines.filter((line) => line.includes('the profile did not finish'))).toHaveLength(3);
  });

  it('stops the run when the guard refuses a statement, and does not take it for a profile that did not finish', async () => {
    const rig = scripted(false);
    const writing: ReadSession = { profile: async () => { throw new WritingStatementRefused('x'); } };
    await expect(measureExisting({ gate: rig.gate, source, session: writing }, plan)).rejects.toBeInstanceOf(WritingStatementRefused);
  });

  it.each(['CREATE INDEX i FOR (n:X) ON (n.p)', 'MATCH (n) SET n.p = 1', 'MATCH (n) DETACH DELETE n', 'DROP DATABASE x', 'MERGE (n:X)', 'LOAD CSV FROM "f" AS r RETURN r', 'GRANT READ ON GRAPH * TO r'])('refuses to send %s', async (statement) => {
    const inner: ReadSession = { profile: async () => { throw new Error('reached the server'); } };
    await expect(checkedSession(inner).profile(statement, {})).rejects.toThrow('reads only');
  });
});
