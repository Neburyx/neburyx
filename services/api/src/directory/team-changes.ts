import { adminTeamCreateRequestSchema, adminTeamMemberAddRequestSchema, adminTeamRenameRequestSchema, adminTeamSavedSchema, type AdminTeamSaved, type TeamChangesStore, type TeamMemberSaved, type TeamRemoved, type TeamSaved } from '@neburyx/contracts';
import { z } from 'zod';
import { AppError } from '../errors.js';
import type { Principal } from '../seams/seams.js';

interface Ask {
  readonly principal: Principal;
  readonly traceId: string;
  /** The look at the caller, taken under the lock of the change. */
  readonly confirm: () => Promise<void>;
}

type Refusal = Extract<TeamSaved | TeamRemoved | TeamMemberSaved, { outcome: 'refused' }>['refusal'];

function refusedAs(refusal: Refusal): AppError {
  if (refusal === 'unknown-team' || refusal === 'unknown-person') return new AppError('NOT_FOUND');
  if (refusal === 'not-allowed') return new AppError('ACCESS_DENIED');
  if (refusal === 'not-recorded') return new AppError('AUDIT_UNAVAILABLE');
  return new AppError('CONFLICT', { reason: refusal });
}

function answered(saved: TeamSaved | TeamMemberSaved): AdminTeamSaved {
  if (saved.outcome === 'refused') throw refusedAs(saved.refusal);
  return adminTeamSavedSchema.parse({ id: saved.id, version: saved.version });
}

function asked<Body>(schema: z.ZodType<Body>, body: unknown): Body {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  return parsed.data;
}

/** No store is single sign-on mode, where nothing of a team can be changed. */
function storeOf(store: TeamChangesStore | undefined): TeamChangesStore {
  if (store === undefined) throw new AppError('NOT_FOUND');
  return store;
}

function teamOf(teamId: string): string {
  const id = z.uuid().safeParse(teamId);
  if (!id.success) throw new AppError('NOT_FOUND');
  return id.data.toLowerCase();
}

/** Makes a team. The caller is an Administrator already, as for the two below. */
export async function createTeam(store: TeamChangesStore | undefined, { principal, traceId, confirm }: Ask, body: unknown): Promise<AdminTeamSaved> {
  const changes = storeOf(store);
  const { name } = asked(adminTeamCreateRequestSchema, body);
  return answered(await changes.create({ name, actorId: principal.id, traceId, confirm }));
}

export async function renameTeam(store: TeamChangesStore | undefined, { principal, traceId, confirm }: Ask, teamId: string, body: unknown): Promise<AdminTeamSaved> {
  const changes = storeOf(store);
  const id = teamOf(teamId);
  const request = asked(adminTeamRenameRequestSchema, body);
  return answered(await changes.rename({ ...request, teamId: id, actorId: principal.id, traceId, confirm }));
}

export async function deleteTeam(store: TeamChangesStore | undefined, { principal, traceId, confirm }: Ask, teamId: string, expectedVersion: number | undefined): Promise<void> {
  const changes = storeOf(store);
  const id = teamOf(teamId);
  if (expectedVersion === undefined) throw new AppError('INVALID_REQUEST');
  const removed = await changes.remove({ teamId: id, expectedVersion, actorId: principal.id, traceId, confirm });
  if (removed.outcome === 'refused') throw refusedAs(removed.refusal);
}

export async function addTeamMember(store: TeamChangesStore | undefined, { principal, traceId, confirm }: Ask, teamId: string, body: unknown): Promise<AdminTeamSaved> {
  const changes = storeOf(store);
  const id = teamOf(teamId);
  const { userId, expectedVersion } = asked(adminTeamMemberAddRequestSchema, body);
  return answered(await changes.addMember({ teamId: id, personId: userId.toLowerCase(), expectedVersion, actorId: principal.id, traceId, confirm }));
}

export async function removeTeamMember(store: TeamChangesStore | undefined, { principal, traceId, confirm }: Ask, teamId: string, userId: string, expectedVersion: number | undefined): Promise<void> {
  const changes = storeOf(store);
  const id = teamOf(teamId);
  const person = z.uuid().safeParse(userId);
  if (!person.success) throw new AppError('NOT_FOUND');
  if (expectedVersion === undefined) throw new AppError('INVALID_REQUEST');
  const removed = await changes.removeMember({ teamId: id, personId: person.data.toLowerCase(), expectedVersion, actorId: principal.id, traceId, confirm });
  if (removed.outcome === 'refused') throw refusedAs(removed.refusal);
}
