import { randomUUID } from 'node:crypto';
import type { InvestigationResponse } from '@neburyx/contracts';

export interface Call {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly url: string;
  readonly payload?: object;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface Work {
  readonly investigationId: string;
  readonly viewId: string;
  readonly exportId: string;
  readonly patternId: string;
  readonly runId: string;
  readonly draft: Pick<InvestigationResponse['draft'], 'version' | 'layout' | 'queryContext'>;
  /** For a signed-in person, the read the draft was made from, which a write of it sends back. */
  readonly basis?: string;
  readonly investigationVersion?: number;
  readonly viewVersion?: number;
}

export const UNKNOWN = '0192f000-0000-7000-8000-00000000ffff';

export const BY_ID: readonly (readonly [string, (work: Work, id: (real: string) => string) => Call])[] = [
  ['the investigation and its draft', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}` })],
  ['its view list', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}/views` })],
  ['a draft write', (work, id) => ({ method: 'PUT', url: `/v1/investigations/${id(work.investigationId)}/draft`, payload: { layout: work.draft.layout, queryContext: work.draft.queryContext, notes: null, ...(work.basis === undefined ? {} : { basis: work.basis }) }, headers: { 'if-match': `"${work.draft.version}"` } })],
  ['a rename', (work, id) => ({ method: 'PUT', url: `/v1/investigations/${id(work.investigationId)}`, payload: { title: 'Mine', expectedVersion: work.investigationVersion ?? 1 } })],
  ['a status change', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/status`, payload: { status: 'closed', expectedVersion: work.investigationVersion ?? 1 } })],
  ['a delete', (work, id) => ({ method: 'DELETE', url: `/v1/investigations/${id(work.investigationId)}`, headers: { 'if-match': `"${work.investigationVersion ?? 1}"` } })],
  ['a restore', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/restore`, payload: { expectedVersion: work.investigationVersion ?? 1 } })],
  ['a view save', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/views`, payload: { name: 'Mine', notes: null }, headers: { 'if-match': `"${work.draft.version}"` } })],
  ['a view rename', (work, id) => ({ method: 'PUT', url: `/v1/investigations/${id(work.investigationId)}/views/${id(work.viewId)}`, payload: { name: 'Mine' }, headers: { 'if-match': `"${work.viewVersion ?? 1}"` } })],
  ['a view delete', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/views/${id(work.viewId)}/delete`, payload: {}, headers: { 'if-match': `"${work.viewVersion ?? 1}"` } })],
  ['a view restore', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/views/${id(work.viewId)}/restore`, headers: { 'if-match': `"${work.draft.version}"` } })],
  ['an export creation', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/exports`, payload: { kind: 'view', format: 'json', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }] }, headers: { 'idempotency-key': `key-${randomUUID()}` } })],
  ['an export record', (work, id) => ({ method: 'GET', url: `/v1/exports/${id(work.exportId)}` })],
  ['an export download', (work, id) => ({ method: 'GET', url: `/v1/exports/${id(work.exportId)}/download` })],
  ['a run of a private pattern', (work, id) => ({ method: 'POST', url: `/v1/patterns/${id(work.patternId)}/run`, payload: { anchor: { entityType: 'widget', stableId: 'W-1' } }, headers: { 'idempotency-key': `key-${randomUUID()}` } })],
  ['a copy of a private pattern', (work, id) => ({ method: 'POST', url: `/v1/patterns/${id(work.patternId)}/copy` })],
  ['a change of a private pattern', (work, id) => ({ method: 'PUT', url: `/v1/patterns/${id(work.patternId)}`, payload: { name: 'Mine', expectedVersion: 1 } })],
  ['a delete of a private pattern', (work, id) => ({ method: 'DELETE', url: `/v1/patterns/${id(work.patternId)}`, headers: { 'if-match': '"1"' } })],
  ['the saved checked list', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}/checked-list` })],
  ['a save of a checked list', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/checked-lists`, payload: { runId: id(work.runId) } })],
];
