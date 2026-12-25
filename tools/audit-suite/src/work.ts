import { investigationResponseSchema, openInvestigationResponseSchema, saveViewResponseSchema } from '@neburyx/contracts';
import { expect } from 'vitest';
import type { Installation, Sent, Session } from '../../../services/api/src/testing/installation.js';
import type { Answer } from './route-calls.js';

/** An installation and the person signed in to it whose work a case uses. */
export interface World {
  readonly app: Installation;
  readonly session: Session;
}

export const ANCHOR = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };

let keys = 0;
export const newKey = (): Readonly<Record<string, string>> => ({ 'idempotency-key': `audit-suite-${String((keys += 1)).padStart(8, '0')}` });
export const post = (url: string, payload: object, headers: Readonly<Record<string, string>> = {}): Sent => ({ method: 'POST', url, payload, headers });
export const ifMatch = (version: number): Readonly<Record<string, string>> => ({ 'if-match': `"${version}"` });
export const succeeded = (answer: Answer): void => expect(answer.statusCode, answer.body).toBeLessThan(300);

export async function ok(world: World, request: Sent): Promise<Answer> {
  const answer = await world.app.call(world.session, request);
  succeeded(answer);
  return answer;
}

export const openInvestigation = async (world: World): Promise<string> => openInvestigationResponseSchema.parse((await ok(world, post('/v1/investigations', { sourceId: 'demo', entity: ANCHOR }))).json()).investigation.id;

export const versionsOf = async (world: World, id: string) => {
  const found = investigationResponseSchema.parse((await ok(world, { method: 'GET', url: `/v1/investigations/${id}` })).json());
  return { investigation: found.investigation.version, draft: found.draft.version };
};

export const saveView = async (world: World, id: string) => saveViewResponseSchema.parse((await ok(world, post(`/v1/investigations/${id}/views`, { name: 'First view', notes: null }, ifMatch((await versionsOf(world, id)).draft)))).json()).view;
