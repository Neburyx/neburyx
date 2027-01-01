import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHECKED_ACTIONS, INVESTIGATION_IDS, RESOURCE_TYPES, resourceShown, SOURCELESS_ACTIONS } from './view-rules.js';

const inventory = readFileSync(fileURLToPath(new URL('../../../../docs/audit-events.md', import.meta.url)), 'utf8');
const documented = [...new Set([...inventory.matchAll(/^\| `([a-z_.-]*[a-z_])` \|/gm)].map((match) => match[1] ?? ''))].sort();

const repository = fileURLToPath(new URL('../../../../', import.meta.url));

/** Every source file of the server and of the extensions, tests and their helpers aside. */
const sources: ReadonlyMap<string, string> = new Map(
  ['services/api/src', ...readdirSync(`${repository}ee`, { withFileTypes: true }).filter((entry) => entry.isDirectory() && existsSync(`${repository}ee/${entry.name}/src`)).map((entry) => `ee/${entry.name}/src`)]
    .flatMap((folder) => readdirSync(`${repository}${folder}`, { recursive: true, encoding: 'utf8' }).map((file) => `${folder}/${file}`))
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.includes('/testing/'))
    .map((file) => [file, readFileSync(`${repository}${file}`, 'utf8')]),
);

/** The files that write an event naming an investigation as its resource, with the actions whose successful events they write. */
const INVESTIGATION_WRITERS: Readonly<Record<string, readonly (keyof typeof INVESTIGATION_IDS)[]>> = {
  'ee/evidence/src/capture-route.ts': ['evidence.pack.create'],
  'ee/evidence/src/pack-routes.ts': ['evidence.pack.read', 'evidence.pack.download'],
};

/** The actions whose events name a source. A new action goes here, or into `SOURCELESS_ACTIONS` where it never names one: left in neither, or with no source and not listed there, the log leaves its events out. */
const WITH_A_SOURCE: readonly string[] = [
  'admin-sources.stored-check', 'admin.grants.update', 'admin.limits.read', 'admin.limits.update', 'agent.run.answer-not-kept', 'agent.run.cancel', 'agent.run.closed',
  'agent.run.continuation.read', 'agent.run.decision', 'agent.run.decision-refused', 'agent.run.expired', 'agent.run.refused', 'agent.run.removal-failed',
  'agent.run.result.read', 'agent.run.started', 'agent.run.status.read', 'agent.run.unconfirmed', 'ai.case-summary', 'ai.case-summary.closed',
  'ai.case-summary.copied', 'ai.case-summary.copy_attempted', 'ai.case-summary.read', 'ai.notes.read', 'ask.classify', 'ask.continue',
  'ask.file_query', 'ask.question', 'assistant.agent', 'assistant.ask', 'assistant.confirmation', 'assistant.continue',
  'assistant.overview', 'assistant.route', 'assistant.thread.cleared', 'assistant.thread.context', 'assistant.thread.read', 'assistant.turn.closed',
  'assistant.turn.part', 'assistant.turn.step', 'assistant.view', 'checked-list.read', 'checked-list.save', 'checked-list.save.refused',
  'edge.aggregate_sample', 'edge.aggregate_summary', 'edge.derived_support', 'edge.load', 'entity.degree_preview', 'entity.derived_rule_run',
  'entity.linked_entities_count', 'entity.linked_entities_run', 'entity.load', 'entity.search', 'entity.search_context', 'entity.search_evidence',
  'entity.search_facets', 'entity.search_related', 'entity.shared_attribute_count', 'entity.shared_attribute_run', 'entity.template_run', 'evidence.pack.create',
  'evidence.pack.download', 'evidence.pack.purge', 'evidence.pack.read', 'export.create', 'export.download', 'exports.metadata',
  'gate.read', 'graph.expand', 'graph.read_refs', 'graph.shortest_paths_count', 'graph.shortest_paths_run', 'investigation.archive',
  'investigation.close', 'investigation.delete', 'investigation.open', 'investigation.open.oversight', 'investigation.purge', 'investigation.reopen',
  'investigation.restore', 'investigation.transfer', 'investigation.view.delete', 'investigation.view.rename', 'investigation.view.restore', 'investigation.view.save', 'investigations.list',
  'investigations.restore', 'investigations.snapshot', 'lookup.approval', 'lookup.destinations', 'lookup.outcome', 'lookup.prepare',
  'lookup.send', 'lookup.unconfirmed', 'pattern.change', 'pattern.copy', 'pattern.count', 'pattern.delete',
  'pattern.list', 'pattern.preview', 'pattern.purge', 'pattern.run', 'pattern.save', 'pattern.share',
  'pattern.unshare', 'pattern.validate', 'request.replay', 'request.withheld', 'screening.read', 'sensitive.access',
  'source.capabilities', 'source.connectivity', 'source.degree_probe', 'source.link', 'source.privileges', 'source.profile',
  'source.rebind', 'source.schema_draft_constraints', 'source.schema_draft_indexes', 'source.schema_draft_tokens', 'source.schema_indexes', 'source.schema_tokens',
  'source.stable_id_duplicates', 'source.test', 'source.type_rules.record', 'source.write_probe', 'sources.stored-check', 'template.list',
];

describe('the audit view rules', () => {
  it('declare the ids of every action whose writer names an investigation as the resource as checked', () => {
    const writers = [...sources].filter(([, text]) => text.includes("resourceType: 'investigation'")).map(([file]) => file);
    expect(writers.sort()).toEqual(Object.keys(INVESTIGATION_WRITERS).sort());
    for (const action of Object.values(INVESTIGATION_WRITERS).flat()) expect(INVESTIGATION_IDS[action], action).toBe('checked');
  });

  it('classify every resource type a writer names', () => {
    const constants = new Map([...sources.values()].flatMap((text) => [...text.matchAll(/const ([A-Z_]+) = '([^']*)'/g)].map((match) => [match[1], match[2]] as const)));
    const written = [...sources.values()].flatMap((text) => [...text.matchAll(/resourceType: (?:'([^']*)'|([A-Z_]+)\b)/g)].map((match) => match[1] ?? constants.get(match[2]) ?? match[2] ?? ''));
    expect(written.length).toBeGreaterThan(20);
    expect([...new Set(written)].filter((type) => !Object.hasOwn(RESOURCE_TYPES, type))).toEqual([]);
  });

  it('say for every documented action how it stands with investigation ids', () => {
    expect(documented.length).toBeGreaterThan(100);
    expect(Object.keys(INVESTIGATION_IDS).sort()).toEqual(documented);
  });

  it('say for every documented action whether its events name a source', () => {
    expect([...WITH_A_SOURCE, ...SOURCELESS_ACTIONS].sort()).toEqual(documented);
  });

  it('leave no action of a writer out of the audit guide', () => {
    const written = [...sources.values()].flatMap((text) => [...text.matchAll(/(?:\baction: |_AUDIT_ACTION = )'([a-z_-]+(?:\.[a-z_-]+)+)'/g)].map((match) => match[1] ?? ''));
    expect(written.length).toBeGreaterThan(30);
    expect([...new Set(written)].filter((action) => !documented.includes(action))).toEqual([]);
  });

  it('trust only actions that are documented, and list only documented actions without a source', () => {
    for (const action of [...CHECKED_ACTIONS, ...SOURCELESS_ACTIONS]) expect(documented).toContain(action);
  });

  it('release the reference of an investigation only while it is live, and of a mapping name only where nothing is hidden', () => {
    const of = (type: string, live: boolean, restricted: boolean) => resourceShown({ type, ref: 'reference', live, restricted })?.ref ?? null;
    expect([of('investigation', true, false), of('investigation', false, false)]).toEqual(['reference', null]);
    expect([of('ask-intent', false, false), of('ask-intent', false, true)]).toEqual(['reference', null]);
    expect(of('entity', true, false)).toBeNull();
    expect(resourceShown({ type: 'constructor', ref: 'reference', live: false, restricted: false })).toBeNull();
  });
});
