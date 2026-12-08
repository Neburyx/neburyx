import { randomUUID } from 'node:crypto';
import { agentRunStatusResponseSchema, entityViewKey, lookupPrepareResponseSchema, openInvestigationResponseSchema, type AuditEvent } from '@neburyx/contracts';
import { createEnterpriseExtension, createMemoryAgentRunStore, runTraceOf } from '@neburyx/ee-ask';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveSigningKey } from '../ask/signing-key.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { loadLookupConfig } from '../lookup/load.js';
import { createLookupTransport } from '../lookup/transport.js';
import { parseMapping } from '../mapping/load.js';
import type { SourceModel } from '../mapping/model.js';
import { lookupAnswer } from '../testing/held-elements.js';
import { LOOKUP_HOST, destinationOf, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { startStandin, type Standin } from '../testing/lookup-standin.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { PACKS, packMappingText, type Pack } from '../testing/pack-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

/** The text the destination answers with: it must never reach a run's row, events, status, result or checked list, nor any route of the agent. */
const RESULT_TEXT = 'OUTSIDE-ANSWER-7741';
const KEY = Buffer.alloc(32, 7);

let standin: Standin;
beforeAll(async () => {
  standin = await startStandin();
  standin.handle((_request, response) => void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'found', items: [{ data: { note: RESULT_TEXT } }] })));
});
afterAll(async () => {
  await standin.close();
  removeLookupFolders();
});

/** The pack's start type, read from its own mapping: the start of its first shared-attribute pattern, and a property of it a lookup may send. No pack word is written here. */
function startOf(source: SourceModel) {
  const preset = source.presets.find((each) => each.template === 'shared-attribute');
  const anchor = source.entities.find((each) => each.type === preset?.bind['anchor']);
  if (anchor === undefined) throw new Error('the pack has a shared-attribute pattern over a mapped type');
  const property = anchor.titleProperties.find((name) => name !== anchor.stableId) ?? anchor.stableId;
  return { anchor, property };
}

/** The real application over one pack's mapping, with a lookup destination on the loopback stand-in and the real extension with the agent alone on. */
async function rigOf(pack: Pack) {
  const durable: AuditEvent[] = [];
  const store = createMemoryAgentRunStore();
  const mapping = parseMapping(packMappingText(pack), 'neburyx.yaml');
  const source = mapping.sources[0] as SourceModel;
  const { anchor, property } = startOf(source);
  const extension = createEnterpriseExtension({
    agentStores: {
      runStore: () => Object.assign(Object.create(store) as typeof store, { close: async () => undefined }),
      auditReader: () => ({ read: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }), close: async () => undefined }),
    },
  });
  expect(await extension.configure?.({}, {}, { sourceIds: [source.id], features: { ask: false, summary: false, assistant: false }, agent: { wanted: true, explicit: true, only: true } })).toEqual({
    ok: true,
  });
  const stores = extension.openStores?.({
    databaseUrl: 'postgres://app@db.example.test:5432/neburyx',
    poolSize: 1,
    connectionTimeoutMs: 100,
    statementTimeoutMs: 100,
    queryTimeoutMs: 100,
    newId: () => randomUUID(),
    onConnectionError: () => undefined,
  });
  const sink = { record: async (event: AuditEvent) => void durable.push(event) };
  extension.attachAudit?.(sink);
  extension.attachDurableAudit?.(sink);
  const node = (id: string) => plainNode([anchor.label], { [anchor.stableId]: id, [property]: id === 'S-1' ? 'Start value' : id }, `4:s:${anchor.type}:${id}`);
  const scripted = async (call: ExecuteCall): Promise<ExecuteOutcome> => {
    if (call.templateId === 'entity-load') return { status: 'rows', rows: [{ n: node(String(call.parameters['stableId'])) }] };
    return { status: 'rows', rows: [] };
  };
  const respond = async (call: ExecuteCall): Promise<ExecuteOutcome> => (await lookupAnswer(call, mapping, scripted)) ?? scripted(call);
  const lookup = loadLookupConfig(
    makeLookupFile(lookupFileText(destinationOf({ url: `https://${LOOKUP_HOST}:${standin.port}/v1/check`, fields: [{ entityType: anchor.type, property, parameter: 'subject' }] }))),
    mapping,
  );
  const lookupTransport = createLookupTransport({ resolve: () => Promise.resolve(['127.0.0.1']), ca: standin.ca, permitAddress: (address) => address === '127.0.0.1' });
  const app = await startSearchApp({ mapping, respond, appOptions: { extension, previewOn: true, lookup, lookupTransport, signingKey: deriveSigningKey(KEY) } });
  const opened = await app.app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: source.id, entity: { sourceId: source.id, entityType: anchor.type, stableId: 'S-1' } } });
  const investigation = openInvestigationResponseSchema.parse(opened.json()).investigation;
  const stop = async (): Promise<void> => {
    await stores?.stopRuns?.();
    await app.app.close();
    await stores?.close();
  };
  return { app, source, anchor, store, durable, investigation, stop };
}

describe.each(PACKS.map((pack) => [pack] as const))('a lookup in the investigation of an agent run, on the %s pack', (pack) => {
  it('never reaches the run: its record, events, status, result, checked list and the agent routes hold none of the lookup result', async () => {
    const rig = await rigOf(pack);
    const { investigation, source, anchor } = rig;
    const prepared = await rig.app.app.inject({
      method: 'POST',
      url: '/v1/lookup/prepare',
      payload: { investigationId: investigation.id, destinationId: 'outside-one', ref: { entityType: anchor.type, stableId: 'S-1' }, mask: false },
    });
    expect(prepared.statusCode).toBe(200);
    const sent = await rig.app.app.inject({ method: 'POST', url: '/v1/lookup/send', payload: { approvalToken: lookupPrepareResponseSchema.parse(prepared.json()).approvalToken } });
    // the result was in the application: a check that could not see it would pass for the wrong reason
    expect(sent.statusCode).toBe(200);
    expect(sent.body).toContain(RESULT_TEXT);

    const url = `/v1/agent/investigations/${investigation.id}/runs`;
    const begun = await rig.app.app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': 'application/json', 'idempotency-key': `isolation-${randomUUID()}` },
      payload: { sourceId: source.id, selection: [entityViewKey({ sourceId: source.id, entityType: anchor.type, stableId: 'S-1' })] },
    });
    expect(begun.statusCode).toBe(200);
    const { runId } = begun.json() as { runId: string };
    const status = async () => agentRunStatusResponseSchema.parse((await rig.app.app.inject({ url: `${url}/${runId}` })).json());
    await vi.waitFor(async () => expect(['running', 'waiting']).not.toContain((await status()).state), { timeout: 10_000, interval: 10 });

    const answers = await Promise.all(
      [`${url}/${runId}`, `${url}/${runId}/result`, `${url}/${runId}/checked-list`, `${url}/${runId}/continuation`, '/v1/agent/plan'].map((path) => rig.app.app.inject({ url: path })),
    );
    // the run read and recorded: a run that stopped before its steps would hold nothing for the wrong reason
    expect((await status()).state).toBe('finished');
    expect(answers.slice(0, 3).map((answer) => answer.statusCode)).toEqual([200, 200, 200]);
    const events = rig.durable.filter((event) => event.traceId === runTraceOf(runId));
    expect(events.filter((event) => event.action === 'assistant.turn.step').length).toBeGreaterThan(0);
    const everything = JSON.stringify([rig.store.rows.get(runId), events, answers.map((answer) => answer.body), rig.app.lines]);
    expect(everything).not.toContain(RESULT_TEXT);
    await rig.stop();
  });
});
