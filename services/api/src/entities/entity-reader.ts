import type { EntityReadResponse, GraphNode } from '@neburyx/contracts';
import { AppError } from '../errors.js';
import type { Normalized } from '../gate/normalize/index.js';
import { ENTITY_LOAD_ID } from '../gate/templates/entity-load.js';
import type { Gate, PlannedFrom } from '../gate/types.js';
import type { MappingModel } from '../mapping/model.js';
import type { SourceAccess } from '../investigations/source-access.js';
import type { Principal } from '../seams/seams.js';

interface EntityReadRequest {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly entityType: string;
  readonly stableId: string;
  readonly mask: boolean;
  /** Set by the route that is the request's own; an inner read for another request leaves it out. */
  readonly rate?: 'count';
  /** As the grant check's own: a policy that could not answer fails the read and records nothing. */
  readonly unanswered?: 'fault';
  /** The view of the request this read is a part of: a policy that no longer answers as it did for it throws `CONFLICT`. */
  readonly plannedFrom?: PlannedFrom;
  /** Aborted when the client gives up the request. */
  readonly signal?: AbortSignal;
}

export interface EntityReader {
  read(request: EntityReadRequest): Promise<GraphNode>;
}

const ONE_ROW = 1;

function isNormalized(item: unknown): item is Normalized {
  return typeof item === 'object' && item !== null && 'nodes' in item && Array.isArray(item.nodes);
}

/** The node of the type the request names, read through the gate. */
async function nodeThrough(gate: Gate, request: EntityReadRequest): Promise<GraphNode> {
  const page = await readThroughGate(gate, request);
  const [item] = page.items;
  if (!isNormalized(item)) throw new AppError('INTERNAL_ERROR');
  // the entity read refuses a row it cannot make a node of, so a page with no node of the type is a read that found no row
  const node = item.nodes.find((candidate) => candidate.ref.entityType === request.entityType);
  if (node === undefined) throw new AppError('NOT_FOUND');
  return node;
}

export function createEntityReader(deps: { readonly gate: Gate; readonly mapping: MappingModel; readonly access: SourceAccess }): EntityReader {
  return {
    async read(request) {
      await deps.access.require(request);
      return nodeThrough(deps.gate, request);
    },
  };
}

/** A read of an entity for its own request: held to one decision on the source, with the mark of that decision beside the node. */
export async function readMarked(deps: { readonly gate: Gate; readonly access: Pick<SourceAccess, 'requireView'> }, request: EntityReadRequest): Promise<EntityReadResponse> {
  const { view, masksValues, mark } = await deps.access.requireView(request);
  if (mark === undefined) return nodeThrough(deps.gate, request);
  const node = await nodeThrough(deps.gate, { ...request, plannedFrom: { restriction: view.restriction, mask: masksValues(request.mask) } });
  return { ...node, access: mark.access };
}

/** A read the gate refuses answers the same `NOT_FOUND` as a source the person may not read, so the two are never told apart; the gate has already recorded the denial. */
async function readThroughGate(gate: Gate, request: EntityReadRequest) {
  try {
    return await gate.run({
      traceId: request.traceId,
      principal: request.principal,
      sourceId: request.sourceId,
      templateId: ENTITY_LOAD_ID,
      params: { entityType: request.entityType, stableId: request.stableId },
      limit: ONE_ROW,
      mask: request.mask,
      ...(request.unanswered === undefined ? {} : { unanswered: request.unanswered }),
      ...(request.plannedFrom === undefined ? {} : { plannedFrom: request.plannedFrom }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
  } catch (error) {
    if (error instanceof AppError && error.code === 'ACCESS_DENIED') throw new AppError('NOT_FOUND');
    throw error;
  }
}
