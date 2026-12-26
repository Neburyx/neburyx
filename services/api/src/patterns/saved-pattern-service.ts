import { z } from 'zod';
import { retentionOf } from '../mapping/retention.js';
import { DEFAULT_PATTERN_LIST_LIMIT, MAX_PATTERN_LIST_LIMIT, PATTERN_LIMITS, patternDefinitionSchema, type AuditSink, type ChangePatternRequest, type DeletePatternResponse, type ListedPattern, type ExpandFilter, type FilterValue, type PatternAvailability, type PatternDefinition, type PatternListResponse, type SavedPattern, type SavePatternRequest } from '@neburyx/contracts';
import type { ListedPatternRow, NewPattern, PatternChange, PatternRow, PatternStore } from '../db/patterns-repository.js';
import type { PatternHistory } from './pattern-events.js';
import type { ChangeCall } from '../investigations/investigation-service.js';
import { recordDelivery } from '../audit/delivery.js';
import { AppError } from '../errors.js';
import type { CursorBinding, CursorCodec } from '../gate/cursor/codec.js';
import type { NamedTypes, SourceAccess } from '../investigations/source-access.js';
import type { StoredReferences } from '../investigations/stored-references.js';
import type { SourceView } from '../gate/source-view.js';
import type { MappingModel, PresetModel, SourceModel } from '../mapping/model.js';
import { FULL_MASK } from '../gate/redact/mask.js';
import type { Principal } from '../seams/seams.js';
import { validatePattern } from './validate.js';
import { availabilityOf } from './availability.js';
import { presetTemplateOf } from './preset-template.js';
import { namedByPattern } from './named-types.js';
import { isWithheld, withheldAvailability } from './withheld.js';

/** The audit action of a source the person may not read, for a save. */
const PATTERN_SAVE_AUDIT_ACTION = 'pattern.save';
/** The audit action of a source the person may not read, for a list. */
export const PATTERN_LIST_AUDIT_ACTION = 'pattern.list';
/** The audit actions of a source the person may not read, for a change and a delete. */
const PATTERN_CHANGE_AUDIT_ACTION = 'pattern.change';
const PATTERN_DELETE_AUDIT_ACTION = 'pattern.delete';
/** The audit action of a source the person may not read, for a copy. */
const PATTERN_COPY_AUDIT_ACTION = 'pattern.copy';

interface SavePatternCall extends ChangeCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly request: SavePatternRequest;
}

interface ListPatternsCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  readonly limit: number | undefined;
  readonly cursor: string | undefined;
}

interface ChangePatternCall extends ChangeCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly id: string;
  readonly request: ChangePatternRequest;
}

interface CopyPatternCall extends ChangeCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly id: string;
}

interface DeletePatternCall extends ChangeCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly id: string;
  readonly expectedVersion: number;
}

export interface SavedPatternService {
  /** Copies a pattern the person may see (their own, or another person's shared one) into a private pattern of theirs, named as the original with a suffix. What the person may not see, a deleted one and an id that is not a pattern's are `NOT_FOUND`. */
  copy(call: CopyPatternCall): Promise<SavedPattern>;
  /** Renames the caller's pattern, changes what it holds, or shares or unshares it. A private pattern of another person, a deleted one and an id that is not a pattern's are `NOT_FOUND`; a shared pattern of another person is `ACCESS_DENIED`; a stale version is `CONFLICT`; what save would refuse is `INVALID_REQUEST`. */
  change(call: ChangePatternCall): Promise<SavedPattern>;
  /** Deletes the caller's pattern (soft: it is purged after the retention period). Another person's shared pattern is `ACCESS_DENIED`. */
  delete(call: DeletePatternCall): Promise<DeletePatternResponse>;
  save(call: SavePatternCall): Promise<SavedPattern>;
  /** A page of the caller's own patterns on a source and the shared patterns of other people on it. A limit of 0 is `INVALID_REQUEST`, above the maximum `QUERY_BUDGET_EXCEEDED`, and a cursor that was not made for this call `CURSOR_INVALIDATED`. */
  list(call: ListPatternsCall): Promise<PatternListResponse>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_TARGET = 'GET /v1/patterns';
const LIST_SORT = 'updated-desc';
const positionSchema = z.strictObject({ updatedKey: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/), id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i) });

/** A pattern as the person is shown it: the starting entity as a reference is shown elsewhere. */
function shownPattern(references: StoredReferences, row: PatternRow): SavedPattern {
  const anchor = row.anchorEntityType === null || row.anchorStableId === null ? null : { entityType: row.anchorEntityType, stableId: references.entityId(row.sourceId, row.anchorEntityType, row.anchorStableId) };
  const common = { id: row.id, sourceId: row.sourceId, name: row.name, askForStartingEntity: row.askForStartingEntity, anchor, visibility: row.visibility, lastRunAt: row.lastRunAt, createdAt: row.createdAt, updatedAt: row.updatedAt, version: row.version };
  if (row.kind === 'definition') return { ...common, kind: 'definition', definition: { ...(row.definition ?? {}) } };
  return { ...common, kind: 'preset-run', presetId: row.presetId ?? '', templateId: row.templateId ?? '', templateVersion: row.templateVersion ?? 1, params: { ...(row.params ?? {}) } };
}

/** A pattern as the list shows it: with its creator's name, and whether it is the caller's own. No id of another person is shown. */
function shownListedPattern(references: StoredReferences, row: ListedPatternRow, callerId: string, availability: PatternAvailability): ListedPattern {
  const owner = { owner: { name: row.ownerName }, ownedByYou: row.ownerId === callerId };
  const shown = shownPattern(references, row);
  return shown.kind === 'definition' ? { ...shown, ...owner, availability } : { ...shown, ...owner, availability };
}

/** A withheld pattern as the list shows it to its creator: the name and what is needed to delete it, nothing of what it holds. */
function shownWithheldPattern(row: ListedPatternRow, callerId: string, view: SourceView): ListedPattern {
  return { id: row.id, sourceId: row.sourceId, name: row.name, kind: 'withheld', visibility: row.visibility, lastRunAt: row.lastRunAt, createdAt: row.createdAt, updatedAt: row.updatedAt, version: row.version, owner: { name: row.ownerName }, ownedByYou: row.ownerId === callerId, availability: withheldAvailability(row, view) };
}

/**
 * The row as a person is answered it. Where something of the source is hidden from them, no stored starting entity is answered, since it is not checked against what they may see; it stays stored,
 * and a run uses it.
 */
function answeredRow<Row extends PatternRow>(row: Row, view: SourceView): Row {
  return view.restriction === undefined ? row : { ...row, anchorEntityType: null, anchorStableId: null };
}

const COPY_SUFFIX = ' (copy)';

/** The name of a copy: the original's name with the suffix (" (copy)", then " (copy 2)", " (copy 3)" for the later tries), the original cut by code points (and trimmed) when the whole would be over the name limit. */
export function copyNameOf(name: string, attempt = 1): string {
  const suffix = attempt <= 1 ? COPY_SUFFIX : ` (copy ${attempt})`;
  const room = PATTERN_LIMITS.nameLength - [...suffix].length;
  const characters = [...name];
  return characters.length <= room ? `${name}${suffix}` : `${characters.slice(0, room).join('').trimEnd()}${suffix}`;
}

/** A template's version is text in code and an integer of 1 or more in a saved pattern. */
export function templateVersionNumber(version: string): number {
  if (!/^[1-9]\d*$/.test(version)) throw new Error('a template version is an integer of 1 or more');
  return Number.parseInt(version, 10);
}

/** The first condition, in step order, on what the mapping marks as personal data, as `<EntityType>.<property>`; `undefined` when there is none. */
function personalConditionOf(definition: PatternDefinition, source: SourceModel): string | undefined {
  const entities = new Map(source.entities.map((entity) => [entity.type, entity]));
  for (const step of definition.steps) {
    const found = (step.conditions ?? []).find((condition) => condition.on === 'neighbor' && (entities.get(step.arrivesAt)?.pii ?? []).includes(condition.property));
    if (found !== undefined) return `${step.arrivesAt}.${found.property}`;
  }
  return undefined;
}

/**
 * Whether a stored pattern holds a condition on what the current mapping marks personal, and on which property: a mapping can mark a property personal after a pattern was saved, so sharing, copying and showing a shared pattern look again.
 * A stored definition that no longer reads as a definition is treated as holding one, with no property to name.
 */
function storedPersonalCondition(row: PatternRow, source: SourceModel): { readonly property?: string } | undefined {
  if (row.kind !== 'definition') return undefined;
  const parsed = patternDefinitionSchema.safeParse(row.definition);
  if (!parsed.success) return {};
  const property = personalConditionOf(parsed.data, source);
  return property === undefined ? undefined : { property };
}

const personalRefusal = (held: { readonly property?: string }): AppError => new AppError('INVALID_REQUEST', { reason: 'pattern-personal-condition', ...held });

const HIDDEN: FilterValue = { kind: 'text', value: FULL_MASK };

/** A condition with a mask where each value was typed, of the same operator. */
function hidden(condition: ExpandFilter): ExpandFilter {
  if (condition.op === 'eq') return { ...condition, value: HIDDEN };
  if (condition.op === 'in') return { ...condition, values: condition.values.map(() => HIDDEN) };
  return { ...condition, ...(condition.from === undefined ? {} : { from: HIDDEN }), ...(condition.to === undefined ? {} : { to: HIDDEN }) };
}

/**
 * A stored pattern as a person the policy masks is shown it: no value typed into a condition on personal data, which only a pattern saved before the mapping marked the property can hold. The property and the operator stay, so the
 * pattern can still be renamed or deleted, and a run refuses it. A condition of a type the mapping no longer names, and a definition that no longer reads as one, show no value either. What is stored is not changed.
 */
function withoutPersonalValues<Row extends PatternRow>(row: Row, source: SourceModel): Row {
  if (row.kind !== 'definition') return row;
  const parsed = patternDefinitionSchema.safeParse(row.definition);
  if (!parsed.success) return { ...row, definition: {} };
  const entities = new Map(source.entities.map((entity) => [entity.type, entity]));
  const steps = parsed.data.steps.map((step) => {
    const personal = (condition: ExpandFilter): boolean => condition.on === 'neighbor' && (entities.get(step.arrivesAt)?.pii.includes(condition.property) ?? true);
    return step.conditions === undefined ? step : { ...step, conditions: step.conditions.map((condition) => (personal(condition) ? hidden(condition) : condition)) };
  });
  return { ...row, definition: { ...parsed.data, steps } };
}

type Asked = Parameters<SourceAccess['noteHidden']>[0];

export function createSavedPatternService(deps: { readonly store: PatternStore; readonly mapping: MappingModel; readonly access: SourceAccess; readonly references: StoredReferences; readonly audit: AuditSink; readonly deliveryAudit: AuditSink; readonly logger: { warn(fields: object, message: string): void }; readonly history: PatternHistory; readonly cursors: CursorCodec }): SavedPatternService {
  /** The held starting entity as it is stored: of the type the pattern starts at, a type the mapping names, and a keyed type's id only as a token of this deployment. */
  function storedAnchor(source: SourceModel, startType: string, anchor: { readonly entityType: string; readonly stableId: string }): { readonly entityType: string; readonly stableId: string } {
    if (anchor.entityType !== startType || !source.entities.some((entity) => entity.type === anchor.entityType)) throw new AppError('INVALID_REQUEST');
    deps.references.authenticate(source.id, anchor.entityType, anchor.stableId);
    return { entityType: anchor.entityType, stableId: deps.references.toStored(source.id, anchor.entityType, anchor.stableId) };
  }

  /** A definition as it may be stored: valid for the source, and with no condition on personal data. The problems are not listed here: the client asks the validate route for them. */
  function checkedDefinition(input: unknown, source: SourceModel): PatternDefinition {
    if (validatePattern(input, source, { mask: false }).length > 0) throw new AppError('INVALID_REQUEST');
    const definition = patternDefinitionSchema.parse(input);
    const property = personalConditionOf(definition, source);
    if (property !== undefined) throw personalRefusal({ property });
    return definition;
  }

  function checkedPresetParams(preset: PresetModel, params: unknown): void {
    // a preset names the types and the relationship, and the starting entity is held apart: the run refuses what they would name again, so a pattern that holds them could never run
    if (!presetTemplateOf(preset).schema.safeParse(params).success) throw new AppError('INVALID_REQUEST');
  }

  function definitionOf(request: Extract<SavePatternRequest, { kind: 'definition' }>, source: SourceModel): NewPattern {
    const definition = checkedDefinition(request.definition, source);
    return {
      sourceId: source.id,
      name: request.name.trim(),
      kind: 'definition',
      presetId: null,
      templateId: null,
      templateVersion: null,
      params: null,
      definition,
      anchor: request.anchor === undefined ? null : storedAnchor(source, definition.anchorType, request.anchor),
    };
  }

  function presetRunOf(request: Extract<SavePatternRequest, { kind: 'preset-run' }>, source: SourceModel): NewPattern {
    const preset = source.presets.find((candidate) => candidate.id === request.presetId);
    if (preset === undefined) throw new AppError('INVALID_REQUEST');
    const template = presetTemplateOf(preset);
    checkedPresetParams(preset, request.params);
    const anchorType = preset.bind['anchor'];
    return {
      sourceId: source.id,
      name: request.name.trim(),
      kind: 'preset-run',
      presetId: preset.id,
      templateId: template.templateId,
      templateVersion: templateVersionNumber(template.version),
      params: { ...request.params },
      definition: null,
      anchor: request.anchor === undefined ? null : storedAnchor(source, anchorType ?? '', request.anchor),
    };
  }

  /** The pattern's change against what it is now: the fields of the other kind are refused, and a held entity must be of the type the pattern starts at, also when the definition changes under it. */
  function changeOf(row: PatternRow, source: SourceModel, request: ChangePatternRequest): Omit<PatternChange, 'id' | 'ownerId' | 'expectedVersion'> {
    if (request.visibility !== undefined) {
      // sharing is a request of its own: one request, one concern, one event
      if (request.name !== undefined || request.definition !== undefined || request.params !== undefined || request.anchor !== undefined) throw new AppError('INVALID_REQUEST');
      const held = request.visibility === 'shared' ? storedPersonalCondition(row, source) : undefined;
      if (held !== undefined) throw personalRefusal(held);
      return { visibility: request.visibility, action: request.visibility === 'shared' ? 'shared' : 'unshared' };
    }
    if (request.name === undefined && request.definition === undefined && request.params === undefined && request.anchor === undefined) throw new AppError('INVALID_REQUEST');
    if ((row.kind === 'definition' && request.params !== undefined) || (row.kind === 'preset-run' && request.definition !== undefined)) throw new AppError('INVALID_REQUEST');
    let startType: string | undefined;
    let definition: PatternDefinition | undefined;
    if (row.kind === 'definition') {
      definition = request.definition === undefined ? undefined : checkedDefinition(request.definition, source);
      startType = definition?.anchorType ?? patternDefinitionSchema.parse(row.definition).anchorType;
    } else {
      // a rename, and clearing the held entity, need no preset: a pattern whose preset the mapping lost can still be renamed
      if (request.params !== undefined || (request.anchor !== undefined && request.anchor !== null)) {
        const preset = source.presets.find((candidate) => candidate.id === row.presetId);
        if (preset === undefined) throw new AppError('INVALID_REQUEST');
        if (request.params !== undefined) checkedPresetParams(preset, request.params);
        startType = preset.bind['anchor'];
      }
    }
    // a held entity that the new definition no longer starts at is refused unless the same request replaces or clears it
    if (definition !== undefined && request.anchor === undefined && row.anchorEntityType !== null && row.anchorEntityType !== definition.anchorType) throw new AppError('INVALID_REQUEST');
    const anchor = request.anchor === undefined || request.anchor === null ? request.anchor : storedAnchor(source, startType ?? '', request.anchor);
    return {
      ...(request.name === undefined ? {} : { name: request.name.trim() }),
      ...(definition === undefined ? {} : { definition }),
      ...(request.params === undefined ? {} : { params: { ...request.params } }),
      ...(anchor === undefined ? {} : { anchor }),
    };
  }

  const bindingOf = (sourceId: string, principal: Principal, policyVersion: string): CursorBinding => ({ source: sourceId, principal: principal.id, policyVersion, filterHash: sourceId, sort: LIST_SORT, target: LIST_TARGET, targetVersion: '1' });

  /** Whether the list holds the row: another person's shared pattern is left out when it is withheld from this person or now holds a condition on personal data. */
  const isListed = (row: ListedPatternRow, callerId: string, view: SourceView): boolean => row.ownerId === callerId || (!isWithheld(row, view) && storedPersonalCondition(row, view.source) === undefined);

  /**
   * One page of the list and where the next begins. What is left out is taken out before the page is counted, so that a short page or a cursor never tells of a pattern that is not shown: rows are
   * read until the page and one more are found, or none are left.
   */
  async function pageOf(callerId: string, sourceId: string, limit: number, after: z.infer<typeof positionSchema> | undefined, view: SourceView): Promise<{ readonly rows: readonly ListedPatternRow[]; readonly next: z.infer<typeof positionSchema> | undefined }> {
    const rows: ListedPatternRow[] = [];
    let position = after;
    for (;;) {
      const found = await deps.store.listPatterns({ ownerId: callerId, sourceId, limit: MAX_PATTERN_LIST_LIMIT, after: position });
      rows.push(...found.rows.filter((row) => isListed(row, callerId, view)));
      position = found.next;
      if (rows.length > limit || position === undefined) break;
    }
    return { rows: rows.slice(0, limit), next: rows.length > limit ? rows[limit - 1]?.position : undefined };
  }

  /** What a request's checks refuse is on record as denied when it names something hidden from the person. */
  async function noted<T>(asked: Asked, view: SourceView, named: NamedTypes, checked: () => T): Promise<T> {
    try {
      return checked();
    } catch (error) {
      if (error instanceof AppError && error.code === 'INVALID_REQUEST') deps.access.noteHidden(asked, view, named);
      throw error;
    }
  }

  /** A withheld pattern is not there for this person, and its refusal is on record. */
  async function refuseWithheld(asked: Asked, view: SourceView, row: PatternRow): Promise<never> {
    deps.access.noteHidden(asked, view, namedByPattern(row));
    throw new AppError('NOT_FOUND');
  }

  return {
    async change({ traceId, principal, id, request, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const row = await deps.store.readRunnablePattern(id, principal.id);
      if (row === undefined) throw new AppError('NOT_FOUND');
      const asked = { traceId, principal, sourceId: row.sourceId, auditAction: PATTERN_CHANGE_AUDIT_ACTION };
      const { view, masksValues } = await deps.access.requireView(asked);
      const { source } = view;
      // a withheld pattern can only be deleted, and only by its creator
      if (isWithheld(row, view)) return refuseWithheld(asked, view, row);
      // only the creator changes what it made; another person sees a pattern only while it is shared, so this is their only refusal
      if (row.ownerId !== principal.id) return deps.access.refuseNotOwner(asked);
      // the version is looked at before what the request holds, as for an investigation
      if (row.version !== request.expectedVersion) throw new AppError('CONFLICT');
      const changes = await noted(asked, view, namedByPattern(request, request.anchor?.entityType), () => changeOf(row, source, request));
      // no reveal is granted on this request, so this is the mask of the decision above
      const masked = masksValues(false);
      await beforeWrite?.();
      const result = await deps.store.changePattern({ id, ownerId: principal.id, expectedVersion: request.expectedVersion, ...changes }, { principal, traceId, audit: deps.audit, history: deps.history });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'conflict') throw new AppError('CONFLICT');
      if (result.outcome === 'name-taken') throw new AppError('CONFLICT', { reason: 'pattern-name-taken' });
      return shownPattern(deps.references, answeredRow(masked ? withoutPersonalValues(result.row, source) : result.row, view));
    },
    async delete({ traceId, principal, id, expectedVersion, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const row = await deps.store.readRunnablePattern(id, principal.id);
      if (row === undefined) throw new AppError('NOT_FOUND');
      const asked = { traceId, principal, sourceId: row.sourceId, auditAction: PATTERN_DELETE_AUDIT_ACTION };
      const { view } = await deps.access.requireView(asked);
      if (row.ownerId !== principal.id) {
        if (isWithheld(row, view)) return refuseWithheld(asked, view, row);
        return deps.access.refuseNotOwner(asked);
      }
      await beforeWrite?.();
      const result = await deps.store.deletePattern({ id, ownerId: principal.id, expectedVersion, retentionDays: retentionOf(deps.mapping).deletedInvestigationsDays }, { principal, traceId, audit: deps.audit, history: deps.history });
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'conflict') throw new AppError('CONFLICT');
      return { id: result.row.id, version: result.row.version, deletedAt: result.deletedAt, purgeAfter: result.purgeAfter };
    },
    async list({ traceId, principal, sourceId, limit, cursor }) {
      if (limit !== undefined && limit < 1) throw new AppError('INVALID_REQUEST');
      if (limit !== undefined && limit > MAX_PATTERN_LIST_LIMIT) throw new AppError('QUERY_BUDGET_EXCEEDED', { maxPage: MAX_PATTERN_LIST_LIMIT });
      const { policyVersion: allowedUnder, view, masksValues } = await deps.access.requireView({ traceId, principal, sourceId, auditAction: PATTERN_LIST_AUDIT_ACTION });
      const { source } = view;
      const binding = bindingOf(sourceId, principal, allowedUnder);
      const position = cursor === undefined ? undefined : positionSchema.safeParse(deps.cursors.verify(cursor, binding));
      if (position !== undefined && !position.success) throw new AppError('CURSOR_INVALIDATED');
      const page = limit ?? DEFAULT_PATTERN_LIST_LIMIT;
      const found = await pageOf(principal.id, sourceId, page, position?.data, view);
      const masked = masksValues(false);
      // availability is judged from what is stored, and only then are the values taken out of what is shown
      const shownOf = (row: ListedPatternRow): ListedPattern => (isWithheld(row, view) ? shownWithheldPattern(row, principal.id, view) : shownListedPattern(deps.references, answeredRow(masked ? withoutPersonalValues(row, source) : row, view), principal.id, availabilityOf(row, source)));
      const answer = { items: found.rows.map(shownOf), nextCursor: found.next === undefined ? null : deps.cursors.mint(binding, { updatedKey: found.next.updatedKey, id: found.next.id }) };
      await recordDelivery(deps.deliveryAudit, { actorId: principal.id, actorRole: principal.role, action: PATTERN_LIST_AUDIT_ACTION, result: 'success', sourceId, traceId, detail: { delivered: { items: answer.items.length } } }, deps.logger);
      return answer;
    },
    async copy({ traceId, principal, id, beforeWrite }) {
      if (!UUID.test(id)) throw new AppError('NOT_FOUND');
      const row = await deps.store.readRunnablePattern(id, principal.id);
      if (row === undefined) throw new AppError('NOT_FOUND');
      const asked = { traceId, principal, sourceId: row.sourceId, auditAction: PATTERN_COPY_AUDIT_ACTION };
      const { view, masksValues } = await deps.access.requireView(asked);
      if (isWithheld(row, view)) return refuseWithheld(asked, view, row);
      const { source } = view;
      // the original is judged again as it is copied: it may have changed since it was read
      let withheld: PatternRow | undefined;
      // the property is that of the row the store judged under its lock
      let held: { readonly property?: string } | undefined;
      const accept = (original: PatternRow): boolean => {
        withheld = isWithheld(original, view) ? original : undefined;
        if (withheld !== undefined) return false;
        held = storedPersonalCondition(original, view.source);
        return held === undefined;
      };
      const masked = masksValues(false);
      await beforeWrite?.();
      const result = await deps.store.copyPattern({ originalId: id, nameOf: copyNameOf, accept }, { principal, traceId, audit: deps.audit, history: deps.history });
      if (withheld !== undefined) return refuseWithheld(asked, view, withheld);
      if (result.outcome === 'not-found') throw new AppError('NOT_FOUND');
      if (result.outcome === 'refused') throw personalRefusal(held ?? {});
      if (result.outcome === 'limit') throw new AppError('INVALID_REQUEST', { reason: 'pattern-limit' });
      if (result.outcome === 'name-taken') throw new AppError('CONFLICT', { reason: 'pattern-name-taken' });
      return shownPattern(deps.references, answeredRow(masked ? withoutPersonalValues(result.row, source) : result.row, view));
    },
    async save({ traceId, principal, request, beforeWrite }) {
      const asked = { traceId, principal, sourceId: request.sourceId, auditAction: PATTERN_SAVE_AUDIT_ACTION };
      const { view } = await deps.access.requireView(asked);
      const { source } = view;
      const pattern = await noted(asked, view, namedByPattern(request, request.anchor?.entityType), () => (request.kind === 'definition' ? definitionOf(request, source) : presetRunOf(request, source)));
      await beforeWrite?.();
      const result = await deps.store.savePattern(pattern, { principal, traceId, audit: deps.audit, history: deps.history });
      if (result.outcome === 'limit') throw new AppError('INVALID_REQUEST', { reason: 'pattern-limit' });
      if (result.outcome === 'name-taken') throw new AppError('CONFLICT', { reason: 'pattern-name-taken' });
      return shownPattern(deps.references, answeredRow(result.row, view));
    },
  };
}
