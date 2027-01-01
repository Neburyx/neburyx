import { auditDetailSchema, isAuditDetailOf, type AdminAuditDetail, type AuditDetail } from '@neburyx/contracts';

/** What a row says of its event's recorded measures: the fields released, or that what is stored could not be read. */
export interface ReleasedDetails {
  readonly details: AdminAuditDetail[];
  readonly detailsUnavailable: boolean;
}

type Value = AdminAuditDetail['value'] | null | undefined;
type Fields = readonly (readonly [AdminAuditDetail['field'], Value])[];

/**
 * The fields of one shape in three parts: codes and fixed measures that say nothing of the source; values taken from the mapping (names of types, properties, intents and tools); and counts of what was read, drawn or held.
 * A person for whom the source has hidden types is given the first part only: a name or a count of the others could tell them of something they may not see.
 */
interface Parts {
  readonly open?: Fields;
  readonly mapping?: Fields;
  readonly counts?: Fields;
  /** The fields of one role at a time: names from the mapping. */
  readonly roles?: readonly { readonly role: NonNullable<AdminAuditDetail['role']>; readonly mapping: Fields }[];
}

type Shape<K extends string> = Extract<AuditDetail, Readonly<Record<K, unknown>>>[K & keyof Extract<AuditDetail, Readonly<Record<K, unknown>>>];

const modelFields = (of: { readonly modelRef?: string | undefined; readonly promptId?: string | undefined; readonly promptVersion?: string | undefined }): Fields => [
  ['model', of.modelRef],
  ['promptId', of.promptId],
  ['promptVersion', of.promptVersion],
];

function aiParts(ai: Shape<'ai'>): Parts {
  return {
    open: [...modelFields(ai), ['tokensIn', ai.tokensIn], ['tokensOut', ai.tokensOut], ['cacheReadTokens', ai.cacheReadTokens], ['cacheWriteTokens', ai.cacheWriteTokens], ['failureClass', ai.failure?.errorClass], ['failureCode', ai.failure?.errorCode]],
  };
}

function summaryParts(summary: Shape<'summary'>): Parts {
  return { open: [['calls', summary.calls], ...modelFields(summary), ['outcome', summary.outcome]], counts: [['elements', summary.elements], ['sentencesKept', summary.sentencesKept], ['sentencesRemoved', summary.sentencesRemoved]] };
}

function turnParts(turn: Shape<'turn'>): Parts {
  return {
    open: [
      ['route', turn.route], ['outcome', turn.outcome], ['cause', turn.cause], ['failureKind', turn.failureKind], ['template', turn.templateId], ['modelCalls', turn.modelCalls], ['propertyValuesSent', turn.propertyValuesSent],
      ...modelFields(turn), ['tokensIn', turn.tokensIn], ['tokensOut', turn.tokensOut],
    ],
    mapping: [['intent', turn.intent]],
    counts: [
      ['steps', turn.steps], ['citedElements', turn.citedElements], ['tableRowsShown', turn.tableRowsShown], ['tableRowsDropped', turn.tableRowsDropped], ['tableRowsNotShown', turn.tableRowsNotShown],
      ['listItemsShown', turn.listItemsShown], ['listItemsDropped', turn.listItemsDropped], ['selectedElements', turn.selectedElements], ['sentencesKept', turn.summarySentencesKept], ['sentencesRemoved', turn.summarySentencesDropped],
    ],
  };
}

function askParts(ask: Shape<'askRun'>): Parts {
  return { open: [['kind', ask.kind], ['outcome', ask.outcome], ['cause', ask.cause], ['valueKind', ask.valueKind], ['template', ask.templateId]], mapping: [['intent', ask.intent]], counts: [['rows', ask.rowCount]] };
}

function stepParts(step: Shape<'step'>): Parts {
  return {
    open: [['kind', step.kind], ['outcome', step.outcome], ['coverage', step.coverage], ['codes', step.codes], ['ceiling', step.ceiling]],
    mapping: [['tool', step.tool], ['operation', step.operation]],
    counts: [['reads', step.cost.reads], ['pages', step.cost.pages], ['rows', step.cost.rows], ['timeMs', step.cost.timeMs]],
  };
}

function runParts(run: Shape<'run'>): Parts {
  switch (run.phase) {
    case 'started':
      return { open: [['phase', run.phase]], counts: [['readLimit', run.limits.reads], ['timeLimitMs', run.limits.timeMs], ['stepLimit', run.limits.steps], ['rowLimit', run.limits.rows], ['referenceLimit', run.limits.references]] };
    case 'closed':
      return {
        open: [['phase', run.phase], ['state', run.state], ['cause', run.cause]],
        counts: [
          ['steps', run.steps], ['refusedSteps', run.refusedSteps], ['unconfirmedSteps', run.unconfirmedSteps], ['reads', run.cost.reads], ['rows', run.cost.rows], ['timeMs', run.cost.timeMs], ['modelCalls', run.cost.modelCalls],
          ['schemaReads', run.cost.schemaReads?.quality === 'exact' ? run.cost.schemaReads.value : run.cost.schemaReads?.quality],
        ],
      };
    case 'refused':
    case 'expired':
    case 'answer-not-kept':
      return { open: [['phase', run.phase], ['reason', run.reason]] };
    case 'decision':
      return { open: [['phase', run.phase], ['decision', run.decision]] };
    case 'decision-refused':
      return { open: [['phase', run.phase], ['cause', run.cause]] };
    case 'unconfirmed':
    case 'removal-failed':
      return { open: [['phase', run.phase]] };
  }
}

function savedListParts(list: Shape<'savedList'>): Parts {
  if (list.phase === 'refused') return { open: [['phase', list.phase], ['reason', list.reason]] };
  return { open: [['phase', list.phase]], counts: [['checksCompleted', list.checks.completed], ['checksPartial', list.checks.partial], ['checksFailed', list.checks.failed], ['checksNotRun', list.checks['not-run']]] };
}

function exportParts(file: Shape<'export'>): Parts {
  return {
    open: [['format', file.format], ['kind', file.kind], ['tab', file.tab], ['refusal', file.refusal]],
    counts: [['rows', file.rows], ['columns', file.columns], ['entities', file.entities], ['relationships', file.relationships], ['maskedFields', file.maskedFields], ['sentencesKept', file.summary?.kept], ['sentencesRemoved', file.summary?.dropped]],
  };
}

function lookupParts(lookup: Shape<'lookup'>): Parts {
  switch (lookup.phase) {
    case 'send':
      return { open: [['phase', lookup.phase]], mapping: [['destination', lookup.destinationId]] };
    case 'outcome':
      return { open: [['phase', lookup.phase], ['outcome', lookup.outcome], ['code', lookup.code], ['dispatched', lookup.dispatched]], counts: [['sizeBytes', lookup.sizeBytes]] };
    case 'unconfirmed':
      return { open: [['phase', lookup.phase], ['outcome', lookup.outcome], ['dispatched', lookup.dispatched]] };
    case 'approval':
    case 'refused':
      return { open: [['phase', lookup.phase], ['reason', lookup.reason]], mapping: [['destination', lookup.destinationId]] };
  }
}

function typeRulesParts(rules: Shape<'typeRules'>): Parts {
  return {
    roles: (['administrator', 'investigator', 'viewer'] as const).flatMap((role) => {
      const change = rules[role];
      return change === undefined
        ? []
        : [{ role, mapping: [['hiddenEntityTypes', change.hidden.entities], ['hiddenRelationshipTypes', change.hidden.relationships], ['shownEntityTypes', change.shown.entities], ['shownRelationshipTypes', change.shown.relationships]] as Fields }];
    }),
  };
}

function partsOf(detail: AuditDetail): Parts {
  if ('limitsChange' in detail && detail.limitsChange !== undefined) {
    // numbers of the console alone: they name nothing of the source
    const { version, changes } = detail.limitsChange;
    return { open: [['limitsVersion', version], ...changes.map(({ key, from, to }) => [key, `${from ?? 'none'} to ${to}`] as const)] };
  }
  if ('ai' in detail && detail.ai !== undefined) return aiParts(detail.ai);
  if ('summary' in detail && detail.summary !== undefined) return summaryParts(detail.summary);
  if ('turn' in detail && detail.turn !== undefined) return turnParts(detail.turn);
  if ('askRun' in detail && detail.askRun !== undefined) return askParts(detail.askRun);
  if ('step' in detail && detail.step !== undefined) return stepParts(detail.step);
  if ('run' in detail && detail.run !== undefined) return runParts(detail.run);
  if ('notes' in detail && detail.notes !== undefined) return { open: [['alreadyCopied', detail.notes.alreadyCopied]], counts: [['copied', detail.notes.copied], ['notCopied', detail.notes.notCopied]] };
  if ('savedList' in detail && detail.savedList !== undefined) return savedListParts(detail.savedList);
  if ('export' in detail && detail.export !== undefined) return exportParts(detail.export);
  if ('evidencePack' in detail && detail.evidencePack !== undefined) return { counts: [['nodes', detail.evidencePack.nodes], ['edges', detail.evidencePack.edges], ['sizeBytes', detail.evidencePack.sizeBytes]] };
  if ('evidencePackAccess' in detail && detail.evidencePackAccess !== undefined) {
    const access = detail.evidencePackAccess;
    return 'cause' in access ? { open: [['cause', access.cause]] } : { counts: [['sizeBytes', access.sizeBytes]] };
  }
  if ('counts' in detail && detail.counts !== undefined) return { counts: [['nodes', detail.counts.nodes], ['edges', detail.counts.edges], ['missing', detail.counts.missing]] };
  if ('delivered' in detail && detail.delivered !== undefined) return { counts: [['items', detail.delivered.items]] };
  if ('cut' in detail && detail.cut !== undefined) return { open: [['byteLimit', detail.cut.limit]], counts: [['valuesCut', detail.cut.values]] };
  if ('fileQuery' in detail && detail.fileQuery !== undefined) return { open: [['reason', detail.reason]], mapping: [['intent', detail.fileQuery.intent]], counts: [['valuesCut', detail.fileQuery.cut?.values]] };
  if ('lookup' in detail && detail.lookup !== undefined) return lookupParts(detail.lookup);
  if ('sensitiveAccess' in detail && detail.sensitiveAccess !== undefined) return { mapping: [['fields', detail.sensitiveAccess.fields]] };
  if ('target' in detail && detail.target !== undefined) return { open: [['target', detail.target]], mapping: [['type', detail.type]] };
  if ('connectionTest' in detail && detail.connectionTest !== undefined) {
    const { modelRef, outcome, durationMs, tokensIn, tokensOut } = detail.connectionTest;
    // the deployment's own model: nothing of a source
    return { open: [['model', modelRef], ['outcome', outcome], ['durationMs', durationMs], ['tokensIn', tokensIn], ['tokensOut', tokensOut]] };
  }
  if ('setting' in detail && detail.setting !== undefined) {
    const { from, to, version } = detail.setting;
    // the resource names the setting
    const word = (value: boolean | number | string): string => (typeof value === 'string' ? value : typeof value === 'number' ? `${value} ${value === 1 ? 'day' : 'days'}` : value ? 'on' : 'off');
    return { open: [['settingBefore', word(from)], ['settingAfter', word(to)], ['settingVersion', version]] };
  }
  if ('typeRules' in detail) return typeRulesParts(detail.typeRules);
  if ('ownerTransfer' in detail) return {};
  if ('rebind' in detail) return { counts: [['investigations', detail.rebind.investigations]] };
  if ('retention' in detail && detail.retention !== undefined) return 'month' in detail.retention ? { open: [['month', detail.retention.month], ['signatures', detail.retention.signatures]] } : {};
  if ('oversightList' in detail) return { open: [['status', detail.oversightList.status]] };
  if ('grantChange' in detail && detail.grantChange !== undefined) return { open: [['change', detail.grantChange.change], ['viewSensitive', detail.grantChange.viewSensitive]] };
  if ('roleChange' in detail && detail.roleChange !== undefined) return { open: [['fromRole', detail.roleChange.from ?? 'none'], ['toRole', detail.roleChange.to ?? 'none']] };
  if ('membershipChange' in detail && detail.membershipChange !== undefined) return { open: [['added', detail.membershipChange.added], ['removed', detail.membershipChange.removed]] };
  if ('teamChange' in detail && detail.teamChange !== undefined) return { open: [['teamVersion', detail.teamChange.version], ['removed', detail.teamChange.removed], ['personId', detail.teamChange.personId]] };
  if ('link' in detail) return { open: [['outcome', detail.link.outcome]] };
  if ('threadClear' in detail && detail.threadClear !== undefined) return { open: [['cleared', detail.threadClear.cleared]] };
  if ('threadRemoval' in detail && detail.threadRemoval !== undefined) return { open: [['threadRule', detail.threadRemoval.rule], ['ruleOrigin', detail.threadRemoval.origin]] };
  if ('clientAddress' in detail && detail.clientAddress !== undefined) return { open: [['clientAddress', detail.clientAddress]] };
  return { open: [['reason', 'reason' in detail ? detail.reason : undefined]] };
}

function released(fields: Fields, role?: AdminAuditDetail['role']): AdminAuditDetail[] {
  return fields.flatMap(([field, value]) => (value === undefined || value === null ? [] : [{ field, value: Array.isArray(value) ? [...value] : value, ...(role === undefined ? {} : { role }) }]));
}

/** The released fields of a stored detail of an event of `action`. `restricted` says the reader may not be told everything of the event's source; `transfer` names the accounts the detail holds the ids of. */
export function releasedDetails(action: string, stored: unknown, restricted: boolean, transfer?: { readonly from: string | null; readonly to: string | null }): ReleasedDetails {
  if (stored === null || stored === undefined) return { details: [], detailsUnavailable: false };
  if (!isAuditDetailOf(action, stored)) return { details: [], detailsUnavailable: true };
  const parsed = auditDetailSchema.parse(stored) as AuditDetail;
  // an account's name is shown to every reader of the log, as an actor's is
  const parts: Parts = 'ownerTransfer' in parsed ? { open: [['fromAccount', transfer?.from], ['toAccount', transfer?.to]] } : partsOf(parsed);
  const open = released(parts.open ?? []);
  if (restricted) return { details: open, detailsUnavailable: false };
  const roles = (parts.roles ?? []).flatMap(({ role, mapping }) => released(mapping, role));
  return { details: [...open, ...released(parts.mapping ?? []), ...released(parts.counts ?? []), ...roles], detailsUnavailable: false };
}
