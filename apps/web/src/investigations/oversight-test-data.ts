import type { Investigation, OversightOpenResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { me } from '../test-utils.js';
import { INVESTIGATION_A, INVESTIGATION_B, investigationOf, knowing, nodeOf, readOf } from './test-data.js';

/** `mine` is the signed-in Administrator's own investigation; `theirs` is another person's, which only the oversight route answers. */
export const MINE = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1', { title: 'My own case' }), node: nodeOf('source-a', 'kind-a', 'A-1') };
export const THEIRS = { investigation: investigationOf(INVESTIGATION_B, 'source-b', 'kind-a', 'C-1', { title: 'Their case', caseRef: 'CASE-9' }), node: nodeOf('source-b', 'kind-a', 'C-1') };

/** The text the record and every read of a source carry for the access it is answered under. */
export const accessOfSource = (sourceId: string): string => `access-of-${sourceId}`;

export function oversightOf(investigation: Investigation, overrides: Partial<OversightOpenResponse> = {}): OversightOpenResponse {
  const { version: _version, ...rest } = investigation;
  const { draft } = readOf(investigation);
  return { investigation: { ...rest, owner: { name: 'Maya Chen' }, access: 'oversight' }, layout: draft.layout, queryContext: draft.queryContext, access: accessOfSource(investigation.sourceId), reusable: true, ...overrides };
}

/** The tags the record and every answer of a source carry for a signed-in person. */
export const tagsOfSource = (sourceId: string) => ({ allowanceTag: `allowance-of-${sourceId}`, sourceTag: `identity-of-${sourceId}` });

export const reviewer = (role: 'administrator' | 'investigator' | 'viewer' = 'administrator') => {
  const person = me({ identityMode: 'user_based', edition: 'enterprise' });
  const sources = ['source-a', 'source-b'].map((sourceId) => ({ sourceId, viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true, access: accessOfSource(sourceId), ...tagsOfSource(sourceId) }));
  return { ...person, principal: { ...person.principal, role }, sources, ...(role === 'viewer' ? { capabilities: ['explore' as const] } : {}) };
};

/** A client of a signed-in Administrator: their own investigation reads as ever, another person's only from the oversight route. Every call that could write or read is recorded. */
export function oversightClient(overrides: Partial<ApiClient> = {}, answer: OversightOpenResponse = oversightOf(THEIRS.investigation)) {
  const asked: string[] = [];
  const base = knowing([MINE], {
    getMe: async () => ({ ok: true, value: reviewer() }),
    getSignInFacts: async () => ({ ok: true, value: { identityMode: 'user_based', organization: 'Example Bank (synthetic)', syntheticData: true } }),
  }).client;
  const client: ApiClient = {
    ...base,
    getInvestigation: async (id, signal) => {
      asked.push(`getInvestigation ${id}`);
      const read = await base.getInvestigation(id, signal);
      return read.ok ? { ok: true, value: { ...read.value, access: accessOfSource(read.value.investigation.sourceId), reusable: true } } : read;
    },
    readOversight: async (id) => (asked.push(`oversight ${id}`), { ok: true, value: answer }),
    getEntity: async (ref) => (asked.push(`getEntity ${ref.stableId}`), { ok: true, value: nodeOf(ref.sourceId, ref.entityType, ref.stableId), access: accessOfSource(ref.sourceId) }),
    readRefs: async (request) => {
      asked.push(`readRefs ${request.entities.map((ref) => ref.stableId).join(',')}`);
      return { ok: true, value: { nodes: request.entities.map((ref) => nodeOf(ref.sourceId, ref.entityType, ref.stableId)), edges: [], missing: { entities: [], edges: [] }, access: accessOfSource(request.sourceId) } };
    },
    saveDraft: async (id, version, body) => (asked.push(`saveDraft ${id}`), base.saveDraft(id, version, body)),
    ...overrides,
  };
  return { client, asked };
}
