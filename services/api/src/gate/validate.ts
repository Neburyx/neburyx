import { AppError, HiddenTypeRefusal } from '../errors.js';
import type { ReferenceKeys } from '../reference/keys.js';
import { readToken } from '../reference/token.js';
import { mapPositionReferences } from './cursor/references.js';
import type { CursorPosition } from './cursor/codec.js';
import { canonicalJson, filterHashOf } from './cursor/binding.js';
import { hopCap } from './hops.js';
import type { CursorBinding, CursorCodec } from './cursor/codec.js';
import { refuseMaskedFileQuery, refuseRestrictedFileQuery, renderFileQuery, type FileQueryDeps } from './file-query.js';
import { renderTemplate, type Rendered } from './render.js';
import type { GateContext, GateRequest, Params, Template, TemplateCatalog } from './types.js';

export interface Validated {
  readonly template: Template;
  readonly params: Params;
  readonly rendered: Rendered;
  /** What a cursor of this read is bound to; the next page's cursor is signed for it. */
  readonly binding: CursorBinding;
  /** For a template that counts its hits across pages: the hits of the pages before this one, as the signed cursor carried them; 0 on the first page. */
  readonly held: number;
  /** For a template that numbers its pages: the place of the page this request reads, 1 for a read with no cursor. */
  readonly page?: number;
}

/** The field of a cursor position that carries the hits of the earlier pages, for a template that counts them (`heldOf`); the gate writes and reads it, the template never sees it. */
export const HELD_FIELD = 'held';

/** The verified position split into the template's own fields and the count of hits it carries; a template that counts hits refuses a position without a whole, non-negative count. */
function splitHeld(template: Template, position: CursorPosition | null): { readonly position: CursorPosition | null; readonly held: number } {
  if (template.heldOf === undefined || position === null) return { position, held: 0 };
  const { [HELD_FIELD]: held, ...rest } = position;
  if (typeof held !== 'number' || !Number.isSafeInteger(held) || held < 0) throw new AppError('CURSOR_INVALIDATED');
  return { position: rest, held };
}

/** The field of a cursor position that carries the place of the page the cursor opens, for a template that numbers its pages (`countsPages`); the gate writes and reads it, the template never sees it. */
export const PAGE_FIELD = 'page';

/** The verified position split into the template's own fields and the place of the page it opens; a template that numbers its pages refuses a position without a whole number from 1. */
function splitPage(template: Template, position: CursorPosition | null): { readonly position: CursorPosition | null; readonly page?: number } {
  if (template.countsPages !== true) return { position };
  if (position === null) return { position, page: 1 };
  const { [PAGE_FIELD]: page, ...rest } = position;
  if (typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1) throw new AppError('CURSOR_INVALIDATED');
  return { position: rest, page };
}

export function findTemplate(catalog: TemplateCatalog, request: Pick<GateRequest, 'templateId'>): Template {
  const template = catalog.find(request.templateId);
  if (!template) throw new AppError('INVALID_REQUEST');
  return template;
}

/** The position of a cursor with each stable ID it holds for a keyed entity type turned from its token back into the value, so that the keyset parameters are built from the real value. */
export function readPosition(template: Template, position: CursorPosition, context: Pick<GateContext, 'model' | 'sourceId'>, references: ReferenceKeys): CursorPosition {
  try {
    return mapPositionReferences(template, position, context, (entityType, stableId) => readToken(references, { sourceId: context.sourceId, entityType }, stableId));
  } catch {
    // a cursor this gate signed holds tokens it made; one that does not read back is a cursor that no longer fits this deployment
    throw new AppError('CURSOR_INVALIDATED');
  }
}

/** The lists of references a template names, with the token in each element of a keyed entity type replaced by the value it stands for; an element that is not an object with an entity type and a stable ID is left for the schema to refuse. */
function readReferenceLists(names: readonly string[], params: object, context: GateContext, references: ReferenceKeys): unknown {
  const lists = Object.fromEntries(
    names.map((name) => {
      const list: unknown = Object.getOwnPropertyDescriptor(params, name)?.value;
      if (!Array.isArray(list)) return [name, list];
      return [
        name,
        list.map((entry: unknown) => {
          if (typeof entry !== 'object' || entry === null) return entry;
          const entityType: unknown = Object.getOwnPropertyDescriptor(entry, 'entityType')?.value;
          const stableId: unknown = Object.getOwnPropertyDescriptor(entry, 'stableId')?.value;
          if (typeof entityType !== 'string' || typeof stableId !== 'string' || context.model.entitiesByType.get(entityType)?.keyed !== true) return entry;
          return { ...entry, stableId: readToken(references, { sourceId: context.sourceId, entityType }, stableId) };
        }),
      ];
    }),
  );
  return { ...params, ...lists };
}

/** The parameters with the token of a keyed entity type's stable ID replaced by the value it stands for; any other parameters are returned as they are, for the schema to check. */
function readReferences(template: Template, params: unknown, context: GateContext, references: ReferenceKeys): unknown {
  if (typeof params === 'object' && params !== null && template.referenceLists !== undefined) return readReferenceLists(template.referenceLists, params, context, references);
  const names = template.referenceParams;
  if (names === undefined || typeof params !== 'object' || params === null) return params;
  const entityType: unknown = Object.getOwnPropertyDescriptor(params, names.entityType)?.value;
  const stableId: unknown = Object.getOwnPropertyDescriptor(params, names.stableId)?.value;
  if (typeof entityType !== 'string' || typeof stableId !== 'string' || context.model.entitiesByType.get(entityType)?.keyed !== true) return params;
  return { ...params, [names.stableId]: readToken(references, { sourceId: context.sourceId, entityType }, stableId) };
}

const textAt = (holder: unknown, name: string): unknown => (typeof holder === 'object' && holder !== null ? Object.getOwnPropertyDescriptor(holder, name)?.value : undefined);

/** Each stable ID a request names as a reference of a type that is not keyed, and each stable ID of a relationship it reads by one, as text; a keyed type's stable ID is the value a token stood for, never a reference. */
export function namedStableIds(template: Template, params: Params, context: GateContext): string[] {
  const unkeyed = (entityType: unknown): boolean => typeof entityType === 'string' && context.model.entitiesByType.get(entityType)?.keyed === false;
  const names = template.referenceParams;
  const single = names !== undefined && unkeyed(params[names.entityType]) ? [params[names.stableId]] : [];
  const listed = (template.referenceLists ?? []).flatMap((name) => {
    const list = params[name];
    return Array.isArray(list) ? list.filter((entry) => unkeyed(textAt(entry, 'entityType'))).map((entry) => textAt(entry, 'stableId')) : [];
  });
  const { edgeLoad } = template;
  const list = edgeLoad?.listParam === undefined ? undefined : params[edgeLoad.listParam];
  const edges = edgeLoad === undefined ? [] : Array.isArray(list) ? list.map((entry) => textAt(entry, 'stableId')) : [params['stableId']];
  return [...single, ...listed, ...edges].filter((id): id is string => typeof id === 'string');
}

/** The statement of a paged read with the position of its page bound as the parameter `cursor`, which is null for the first page. */
export function withPosition(rendered: Rendered, position: CursorPosition | null): Rendered {
  return { ...rendered, parameters: { ...rendered.parameters, cursor: position } };
}

/** For a person something is hidden from, a request that names a record of a type they do not see, alone or in a list, is answered as one that names no record: a hidden type and one the mapping does not declare alike. */
function refuseHiddenReference(template: Template, params: unknown, context: GateContext): void {
  if (context.allowlist.hidden === undefined) return;
  const name = template.referenceParams?.entityType;
  const listed = (template.referenceLists ?? []).flatMap((list): unknown[] => {
    const entries = textAt(params, list);
    return Array.isArray(entries) ? entries.map((entry: unknown) => textAt(entry, 'entityType')) : [];
  });
  const named = [...(name === undefined ? [] : [textAt(params, name)]), ...listed];
  if (named.some((entityType) => typeof entityType === 'string' && !context.allowlist.entityLabels.has(entityType))) throw new HiddenTypeRefusal();
}

export function validateRequest(catalog: TemplateCatalog, template: Template, request: Pick<GateRequest, 'params' | 'limit' | 'cursor'>, context: GateContext, cursors: CursorCodec, references: ReferenceKeys, fileQueries?: FileQueryDeps): Validated {
  if (!catalog.isEnabled(template.id, context.sourceId)) throw new AppError('INVALID_REQUEST');
  refuseHiddenReference(template, request.params, context);
  const parsed = template.paramsSchema.safeParse(readReferences(template, request.params, context, references));
  if (!parsed.success) throw new AppError('INVALID_REQUEST');
  if (!Number.isInteger(request.limit) || request.limit < 1) throw new AppError('INVALID_REQUEST');
  if (template.pathResults === true && request.limit > context.budgets.pathResultsCap && context.budgets.pathResultsCap <= context.budgets.maxPage) throw new AppError('QUERY_BUDGET_EXCEEDED', { pathResultsCap: context.budgets.pathResultsCap });
  if (request.limit > context.budgets.maxPage) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: context.budgets.maxPage });
  const hops = template.hops;
  if (hops !== undefined) {
    const value: unknown = Object.getOwnPropertyDescriptor(parsed.data, 'listParam' in hops ? hops.listParam : hops.param)?.value;
    const requested: unknown = 'listParam' in hops && Array.isArray(value) ? value.length : value;
    // a schema that leaves the declared parameter out of what it parses would skip the bound, so that is a defect and never a pass
    if (typeof requested !== 'number' || !Number.isSafeInteger(requested)) throw new AppError('INTERNAL_ERROR');
    const cap = hopCap(hops.max, context.budgets);
    if (requested > cap) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxHops: cap });
  }
  // a masked field is not an oracle: while masking is asked, a request cannot search, filter or sort by a pii field. A refused request reads nothing and is answered at authorize, whatever it asks
  if (context.mask && context.refused !== true) {
    for (const used of template.usedProperties?.(parsed.data, context.allowlist) ?? []) {
      if ('entityType' in used && used.use !== 'fixed-order' && context.model.entitiesByType.get(used.entityType)?.pii.includes(used.property) === true) throw new AppError('INVALID_REQUEST');
    }
  }
  // a read of a list answers a row for each element at most, so the limit covers the list and no row is ever cut
  if (template.boundedBy !== undefined) {
    const list: unknown = Object.getOwnPropertyDescriptor(parsed.data, template.boundedBy)?.value;
    if (!Array.isArray(list) || list.length > request.limit) throw new AppError('INVALID_REQUEST');
  }
  const refs = template.refsOf(parsed.data);
  if (refs.some((ref) => ref.sourceId !== context.sourceId)) throw new AppError('SOURCE_MISMATCH');
  if (refs.some((ref) => !context.allowlist.entityLabels.has(ref.entityType))) throw new AppError('INVALID_REQUEST');
  const binding: CursorBinding = {
    source: context.sourceId,
    principal: context.principal.id,
    policyVersion: context.policyVersion,
    filterHash: filterHashOf({ params: parsed.data, mask: context.mask }, references.filterHash),
    sort: template.sort ?? '',
    target: template.id,
    targetVersion: template.version,
  };
  if (request.cursor !== undefined && !template.paged) throw new AppError('INVALID_REQUEST');
  // the row cap of a file query is the source's `max_page`, and the gate's: a limit that is not it is not a request this gate makes
  if (template.fileQuery !== undefined && request.limit !== context.budgets.maxPage) throw new AppError('INVALID_REQUEST');
  if (template.fileQuery !== undefined) refuseRestrictedFileQuery(context.allowlist);
  const rendered = template.fileQuery === undefined ? renderTemplate(template, parsed.data, context.allowlist, request.limit, context.budgets.countCap) : renderFileQuery(fileQueries, context.sourceId, parsed.data);
  if (context.mask && template.fileQuery !== undefined) refuseMaskedFileQuery(rendered.cypher, context.model);
  if (!template.paged) return { template, params: parsed.data, rendered, binding, held: 0 };
  // the position is the one this gate signed for this request, or none; a template reads it as the parameter `cursor`. A refused request has no version to check one against: it is answered at authorize
  const counted = splitHeld(template, request.cursor === undefined || context.refused === true ? null : cursors.verify(request.cursor, binding));
  const verified = { ...counted, ...splitPage(template, counted.position) };
  if (verified.position !== null && template.positionFits?.(verified.position) === false) throw new AppError('CURSOR_INVALIDATED');
  const position = verified.position === null ? null : readPosition(template, verified.position, context, references);
  return { template, params: parsed.data, rendered: withPosition(rendered, position), binding, held: verified.held, ...(verified.page === undefined ? {} : { page: verified.page }) };
}
