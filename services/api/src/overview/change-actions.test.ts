import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHANGE_ACTIONS } from './change-actions.js';

const NOT_A_CHANGE = [
  'access.denied', 'admin-sources.stored-check', 'admin.limits.read', 'admin.overview.read', 'agent.run.answer-not-kept', 'agent.run.cancel', 'agent.run.closed',
  'agent.run.continuation.read', 'agent.run.decision', 'agent.run.decision-refused', 'agent.run.expired', 'agent.run.refused', 'agent.run.removal-failed', 'agent.run.result.read',
  'agent.run.started', 'agent.run.status.read', 'agent.run.unconfirmed', 'ai.case-summary', 'ai.connection.test', 'ai.connection.test_attempted', 'ai.case-summary.closed', 'ai.case-summary.copied', 'ai.case-summary.copy_attempted',
  'ai.case-summary.read', 'ai.notes.read', 'ai.route_refused', 'ask.classify', 'ask.continue', 'ask.file_query', 'ask.question', 'assistant.agent', 'assistant.ask',
  'assistant.confirmation', 'assistant.continue', 'assistant.overview', 'assistant.route', 'assistant.thread.cleared', 'assistant.thread.context', 'assistant.thread.listed',
  'assistant.thread.read', 'assistant.thread.removed', 'assistant.turn.closed', 'assistant.turn.part', 'assistant.turn.step', 'assistant.view', 'audit.export.create', 'audit.export.download', 'audit.list',
  'audit.partition.drop', 'audit.pattern_events.purge', 'auth.break_glass.alert', 'auth.break_glass.signin', 'auth.lockout', 'auth.signin', 'auth.signout', 'checked-list.read',
  'checked-list.save', 'checked-list.save.refused', 'edge.aggregate_sample', 'edge.aggregate_summary', 'edge.derived_support', 'edge.load', 'entity.degree_preview',
  'entity.derived_rule_run', 'entity.linked_entities_count', 'entity.linked_entities_run', 'entity.load', 'entity.search', 'entity.search_context', 'entity.search_evidence',
  'entity.search_facets', 'entity.search_related', 'entity.shared_attribute_count', 'entity.shared_attribute_run', 'entity.template_run', 'evidence.pack.create', 'evidence.pack.download',
  'evidence.pack.purge', 'evidence.pack.read', 'export.create', 'export.download', 'exports.metadata', 'gate.read', 'graph.expand', 'graph.read_refs', 'graph.shortest_paths_count',
  'graph.shortest_paths_run', 'investigation.archive', 'investigation.close', 'investigation.delete', 'investigation.list.oversight', 'investigation.open', 'investigation.open.oversight',
  'investigation.purge', 'investigation.reopen', 'investigation.restore', 'investigation.transfer', 'investigation.view.delete', 'investigation.view.rename', 'investigation.view.restore', 'investigation.view.save',
  'investigations.list', 'investigations.restore', 'investigations.snapshot', 'link.verify', 'lookup.approval', 'lookup.destinations', 'lookup.outcome', 'lookup.prepare', 'lookup.send',
  'lookup.unconfirmed', 'pattern.change', 'pattern.copy', 'pattern.count', 'pattern.delete', 'pattern.list', 'pattern.preview', 'pattern.purge', 'pattern.run', 'pattern.save',
  'pattern.share', 'pattern.unshare', 'pattern.validate', 'request.replay', 'request.withheld', 'screening.read', 'sensitive.access', 'source.capabilities', 'source.connectivity',
  'source.degree_probe', 'source.link', 'source.list', 'source.privileges', 'source.profile', 'source.schema_draft_constraints', 'source.schema_draft_indexes', 'source.schema_draft_tokens',
  'source.schema_indexes', 'source.schema_tokens', 'source.stable_id_duplicates', 'source.test', 'source.write_probe', 'sources.stored-check', 'team.membership.changed', 'template.list',
  'user.authenticator_reset.redeem', 'user.grants.read', 'user.invite.list', 'user.list', 'team.list', 'team.members.read', 'user.password.change', 'user.password_reset.redeem',
];

const documented = [...new Set([...readFileSync(new URL('../../../../docs/audit-events.md', import.meta.url), 'utf8').matchAll(/^\| `([a-z][^`]*)`/gm)].map(([, action]) => action ?? ''))];

describe('the actions that are a change', () => {
  it('decides every documented action, once', () => {
    const decided = [...CHANGE_ACTIONS, ...NOT_A_CHANGE];
    expect(documented.filter((action) => !decided.includes(action))).toEqual([]);
    expect(decided.filter((action) => !documented.includes(action))).toEqual([]);
    expect(new Set(decided).size).toBe(decided.length);
  });
});
