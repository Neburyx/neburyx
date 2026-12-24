import neo4j, { type ProfiledPlan } from 'neo4j-driver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assembleGate } from '../gate/assemble.js';
import type { ExecuteCall } from '../gate/executor.js';
import { isAggregateSample } from '../gate/normalize/aggregate.js';
import { AGGREGATE_PRESENCE_ID, AGGREGATE_SAMPLE_ID, isAggregatePresence } from '../gate/templates/aggregate-evidence.js';
import { communitySeams } from '../seams/community-seams.js';
import { createNeo4jExecutor } from '../sources/executor.js';
import { gateRequest, LOCAL_PRINCIPAL } from '../testing/gate.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { envFor, NEO4J_SERIES, runAdmin, runAll, sourceFor, startNeo4j, type RunningNeo4j } from '../testing/neo4j-server.js';

const MANY = 5000;

let server: RunningNeo4j;
const closers: (() => Promise<unknown>)[] = [];

const entities = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId' },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' },
  { type: 'vault', label: 'Vault', stable_id: 'vaultId' },
];
const relationships = [
  { type: 'PAID', from: 'widget', to: 'gadget', observed_at: 'seenAt' },
  { type: 'PLAIN', from: 'widget', to: 'gadget' },
  { type: 'PARTLY', from: 'widget', to: 'gadget', stable_id: 'linkId', observed_at: 'seenAt' },
];
const source = () => sourceFor(server, { entities, relationships });

/** A pair of ends of its own for each case: the widget `w-<name>` and the gadget `g-<name>`, joined as `create` says. */
async function pair(name: string, create: string, labels = ''): Promise<void> {
  await runAdmin(server, `CREATE (a:Widget {widgetId: 'w-${name}'}), (b:Gadget${labels} {gadgetId: 'g-${name}'}) ${create}`);
}

beforeAll(async () => {
  server = await startNeo4j();
  await runAdmin(server, 'CREATE CONSTRAINT widget_unique FOR (n:Widget) REQUIRE n.widgetId IS UNIQUE');
  await runAdmin(server, 'CREATE CONSTRAINT gadget_unique FOR (n:Gadget) REQUIRE n.gadgetId IS UNIQUE');
  await pair('timed', "CREATE (a)-[:PAID {seenAt: datetime('2026-01-01T00:00:00Z')}]->(b)");
  await pair('no-time', 'CREATE (a)-[:PAID]->(b), (a)-[:PLAIN]->(b)');
  await pair('apart', '');
  await pair('backwards', 'CREATE (b)-[:PAID]->(a), (b)-[:PLAIN]->(a), (b)-[:PARTLY]->(a)');
  await pair('other-type', 'CREATE (a)-[:OTHER]->(b)');
  await pair('all-ided', "CREATE (a)-[:PARTLY {linkId: 'L-1'}]->(b), (a)-[:PARTLY {linkId: 7}]->(b)");
  await pair('one-without', "CREATE (a)-[:PARTLY {linkId: 'L-2'}]->(b), (a)-[:PARTLY]->(b)");
  await pair('empty-id', "CREATE (a)-[:PARTLY {linkId: ''}]->(b)");
  await pair('decimal-id', 'CREATE (a)-[:PARTLY {linkId: 1.5}]->(b)');
  await pair('list-id', "CREATE (a)-[:PARTLY {linkId: ['L-3']}]->(b)");
  await pair('hidden-end', 'CREATE (a)-[:PAID]->(b), (a)-[:PLAIN]->(b), (a)-[:PARTLY]->(b)', ':Vault');
  await pair('many', '');
  await runAdmin(server, `MATCH (a:Widget {widgetId: 'w-many'}), (b:Gadget {gadgetId: 'g-many'}) UNWIND range(1, ${String(MANY)}) AS i CREATE (a)-[:PAID {seenAt: datetime('2026-01-01T00:00:00Z') + duration({seconds: i})}]->(b)`);
  await runAdmin(server, 'CALL db.awaitIndexes(120)');
}, 600_000);

afterAll(async () => {
  await runAll([...closers.map((close) => () => close()), () => server?.stop()]);
});

/** The gate over the real adapter, for a person something is hidden from, and the statements it sent. */
function gateFor(hidden: Hidden) {
  const mapping = { sources: [source()] };
  const executor = createNeo4jExecutor({ sources: mapping.sources, env: envFor(server), logger: { warn: () => undefined } });
  closers.push(() => executor.close());
  const sent: ExecuteCall[] = [];
  const recording: typeof executor = { ...executor, execute: (call) => (sent.push(call), executor.execute(call)) };
  const defaults = communitySeams();
  const policy = restrictingPolicy({ [LOCAL_PRINCIPAL.id]: hidden });
  const declaredTypesOf = () => ({ entityTypes: new Set(entities.map((entity) => entity.type)), relationshipTypes: new Set(relationships.map((row) => row.type)) });
  const { gate } = assembleGate({ mapping, seams: { policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit }, executor: recording, logger: { warn: () => undefined }, declaredTypesOf });
  const run = async (templateId: string, type: string, name: string) => {
    const ends = [{ sourceId: 'graph', entityType: 'widget', stableId: `w-${name}` }, { sourceId: 'graph', entityType: 'gadget', stableId: `g-${name}` }];
    const [item] = (await gate.run(gateRequest({ sourceId: 'graph', templateId, params: { type, ends }, limit: 1 }))).items;
    return item;
  };
  return {
    sent,
    /** What each of the two statements says of the pair. */
    async both(type: string, name: string) {
      const sample = await run(AGGREGATE_SAMPLE_ID, type, name);
      const presence = await run(AGGREGATE_PRESENCE_ID, type, name);
      if (!isAggregateSample(sample) || !isAggregatePresence(presence)) throw new Error('not the items of an aggregate read');
      return { sample: sample.aggregateSample.rows.length > 0 && sample.nodes.length === 2, presence: presence.aggregatePresent };
    },
  };
}

describe(`whether an aggregate has a member, on ${NEO4J_SERIES}`, () => {
  it.each([
    ['a member with a time', 'PAID', 'timed', true],
    ['a member with no time', 'PAID', 'no-time', true],
    ['a type that maps no time', 'PLAIN', 'no-time', true],
    ['no relationship', 'PAID', 'apart', false],
    ['relationships the other way round', 'PAID', 'backwards', false],
    ['the other way round, with no time mapped', 'PLAIN', 'backwards', false],
    ['the other way round, of a type with an ID', 'PARTLY', 'backwards', false],
    ['a relationship of another type', 'PAID', 'other-type', false],
    ['only relationships with a usable ID', 'PARTLY', 'all-ided', false],
    ['one without an ID beside one with it', 'PARTLY', 'one-without', true],
    ['an empty ID', 'PARTLY', 'empty-id', true],
    ['a decimal ID', 'PARTLY', 'decimal-id', true],
    ['a list as ID', 'PARTLY', 'list-id', true],
    ['an end that is not there', 'PAID', 'nobody', false],
  ])('is answered the same by the sample and the presence statement: %s', async (_name, type, name, present) => {
    expect(await gateFor({}).both(type, name)).toEqual({ sample: present, presence: present });
  });

  it.each(['PAID', 'PLAIN', 'PARTLY'])('is answered the same for an end that also has a hidden label, over %s', async (type) => {
    expect(await gateFor({}).both(type, 'hidden-end')).toEqual({ sample: true, presence: true });
    expect(await gateFor({ entityTypes: ['vault'] }).both(type, 'hidden-end')).toEqual({ sample: false, presence: false });
  });

  it('stops at the first member: the database hits do not grow with the members', async () => {
    const { both, sent } = gateFor({});
    expect(await both('PAID', 'many')).toEqual({ sample: true, presence: true });
    const session = server.admin.session({ database: server.database });
    const hits = async (templateId: string): Promise<number> => {
      const call = sent.find((each) => each.templateId === templateId);
      if (call === undefined) throw new Error(`no ${templateId} statement ran`);
      const parameters = Object.fromEntries(Object.entries(call.parameters).map(([name, value]) => [name, name === 'limit' ? neo4j.int(Number(value)) : value]));
      const { summary } = await session.run(`PROFILE ${call.cypher}`, parameters);
      const total = (plan: ProfiledPlan): number => plan.dbHits + plan.children.reduce((sum, child) => sum + total(child), 0);
      return total(summary.profile as ProfiledPlan);
    };
    try {
      expect(await hits(AGGREGATE_PRESENCE_ID)).toBeLessThan(50);
      expect(await hits(AGGREGATE_SAMPLE_ID)).toBeGreaterThan(MANY);
    } finally {
      await session.close();
    }
  });
});
