import { ADMIN_AUDIT_DETAIL_FIELDS, auditDetailSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { releasedDetails } from './view-details.js';

const HASH = 'ab'.repeat(32);
const RUN = '0192f000-0000-7000-8000-00000000000a';
const prompt = { modelRef: 'model-a', promptId: 'prompt-a', promptVersion: '3' };
const PROMPT = ['model=model-a', 'promptId=prompt-a', 'promptVersion=3'];

/** A stored detail, what a reader of the whole source is told, and what is left for one the source hides types from. */
const SHAPES: readonly [string, unknown, readonly string[], readonly string[]][] = [
  ['ai', { ai: { ...prompt, promptSha256: HASH, runId: RUN, patternCatalog: { count: 2, sha256: HASH }, tokensIn: 10, tokensOut: 'unknown', failure: { errorClass: 'Timeout', errorCode: '504' } } }, [...PROMPT, 'tokensIn=10', 'tokensOut=unknown', 'failureClass=Timeout', 'failureCode=504'], [...PROMPT, 'tokensIn=10', 'tokensOut=unknown', 'failureClass=Timeout', 'failureCode=504']],
  ['summary', { summary: { elements: 7, elementsSha256: HASH, calls: 2, ...prompt, instructionsSha256: HASH, runId: RUN, outcome: 'ok', sentencesKept: 4, sentencesRemoved: 1 } }, ['calls=2', ...PROMPT, 'outcome=ok', 'elements=7', 'sentencesKept=4', 'sentencesRemoved=1'], ['calls=2', ...PROMPT, 'outcome=ok']],
  ['turn', { turn: { route: 'ask', outcome: 'refused', cause: 'value-not-fit', valueKind: 'hidden', intent: 'owners-of', paramsHash: HASH, steps: 3, citedElements: 2, modelCalls: 1, propertyValuesSent: false, runId: RUN, resumes: RUN } }, ['route=ask', 'outcome=refused', 'cause=value-not-fit', 'modelCalls=1', 'propertyValuesSent=false', 'intent=owners-of', 'steps=3', 'citedElements=2'], ['route=ask', 'outcome=refused', 'cause=value-not-fit', 'modelCalls=1', 'propertyValuesSent=false']],
  ['askRun', { askRun: { intent: 'owners-of', kind: 'query', outcome: 'complete', querySha256: HASH, paramsHash: HASH, rowCount: 5, patternId: RUN, patternVersion: 1, runId: RUN } }, ['kind=query', 'outcome=complete', 'intent=owners-of', 'rows=5'], ['kind=query', 'outcome=complete']],
  ['step', { step: { stepId: 'step-1', dispatchId: 'dispatch-1', tool: 'neighbors', kind: 'read', operation: 'expand', parameters: [{ name: 'entity', sha256: HASH }], outcome: 'ok', coverage: ['exact'], codes: ['budget'], cost: { reads: 1, pages: 2, rows: 3, timeMs: 4 }, lists: [{ listId: 'list-1', sha256: HASH }] } }, ['kind=read', 'outcome=ok', 'coverage=exact', 'codes=budget', 'tool=neighbors', 'operation=expand', 'reads=1', 'pages=2', 'rows=3', 'timeMs=4'], ['kind=read', 'outcome=ok', 'coverage=exact', 'codes=budget']],
  ['run started', { run: { phase: 'started', runId: RUN, planVersion: '1', limits: { reads: 1, timeMs: 2, steps: 3, rows: 4, references: 5 }, versions: { policy: 'p', mapping: 'm', mask: true } } }, ['phase=started', 'readLimit=1', 'timeLimitMs=2', 'stepLimit=3', 'rowLimit=4', 'referenceLimit=5'], ['phase=started']],
  ['run closed', { run: { phase: 'closed', runId: RUN, state: 'failed', cause: 'store', steps: 2, refusedSteps: 1, cost: { reads: 3, rows: 4, timeMs: 5, modelCalls: 0, schemaReads: { quality: 'unknown' } } } }, ['phase=closed', 'state=failed', 'cause=store', 'steps=2', 'refusedSteps=1', 'reads=3', 'rows=4', 'timeMs=5', 'modelCalls=0', 'schemaReads=unknown'], ['phase=closed', 'state=failed', 'cause=store']],
  ['run refused', { run: { phase: 'refused', reason: 'closed' } }, ['phase=refused', 'reason=closed'], ['phase=refused', 'reason=closed']],
  ['run decision', { run: { phase: 'decision', runId: RUN, waitId: RUN, stepKey: 'check-a', decision: 'confirm' } }, ['phase=decision', 'decision=confirm'], ['phase=decision', 'decision=confirm']],
  ['notes', { notes: { runId: RUN, copied: 2, notCopied: 1, alreadyCopied: true } }, ['alreadyCopied=true', 'copied=2', 'notCopied=1'], ['alreadyCopied=true']],
  ['savedList', { savedList: { phase: 'saved', listId: RUN, runId: RUN, versions: { policy: 'p', mask: false, mapping: 'm', plan: '1' }, checks: { completed: 1, partial: 2, failed: 3, 'not-run': 4 } } }, ['phase=saved', 'checksCompleted=1', 'checksPartial=2', 'checksFailed=3', 'checksNotRun=4'], ['phase=saved']],
  ['export', { export: { format: 'csv', kind: 'table-csv', tab: 'entities', rows: 3, columns: 4, maskedFields: 1, summary: { runId: RUN, kept: 2, dropped: 0 } } }, ['format=csv', 'kind=table-csv', 'tab=entities', 'rows=3', 'columns=4', 'maskedFields=1', 'sentencesKept=2', 'sentencesRemoved=0'], ['format=csv', 'kind=table-csv', 'tab=entities']],
  ['evidencePack', { evidencePack: { packId: 'pack-1', sha256: HASH, nodes: 1, edges: 2, sizeBytes: 3 } }, ['nodes=1', 'edges=2', 'sizeBytes=3'], []],
  ['evidencePackAccess', { evidencePackAccess: { cause: 'grant' } }, ['cause=grant'], ['cause=grant']],
  ['counts', { counts: { nodes: 1, edges: 2, missing: 3 } }, ['nodes=1', 'edges=2', 'missing=3'], []],
  ['delivered', { delivered: { items: 9 } }, ['items=9'], []],
  ['cut', { cut: { values: 2, limit: 100 } }, ['byteLimit=100', 'valuesCut=2'], ['byteLimit=100']],
  ['fileQuery', { fileQuery: { intent: 'owners-of', queryHash: HASH, cut: { values: 1, limit: 10 } }, reason: 'timeout' }, ['reason=timeout', 'intent=owners-of', 'valuesCut=1'], ['reason=timeout']],
  ['lookup send', { lookup: { phase: 'send', sendId: RUN, destinationId: 'registry', parameters: ['name'], payloadHash: HASH } }, ['phase=send', 'destination=registry'], ['phase=send']],
  ['lookup outcome', { lookup: { phase: 'outcome', sendId: RUN, outcome: 'found', sizeBytes: 12 } }, ['phase=outcome', 'outcome=found', 'sizeBytes=12'], ['phase=outcome', 'outcome=found']],
  ['sensitiveAccess', { sensitiveAccess: { fields: ['Person.tax_id'] } }, ['fields=Person.tax_id'], []],
  ['target', { target: 'entity', type: 'Person' }, ['target=entity', 'type=Person'], ['target=entity']],
  ['typeRules', { typeRules: { viewer: { hidden: { entities: ['Person'], relationships: [] }, shown: { entities: [], relationships: ['OWNS'] } } } }, ['viewer:hiddenEntityTypes=Person', 'viewer:hiddenRelationshipTypes=', 'viewer:shownEntityTypes=', 'viewer:shownRelationshipTypes=OWNS'], []],
  ['rebind', { rebind: { identityHash: HASH, investigations: 4, oldIdentityHashes: [HASH], oldIdentityHashCount: 1 } }, ['investigations=4'], []],
  ['retention of a month', { retention: { month: '2026-01', events: 40, signatures: 'checked' } }, ['month=2026-01', 'signatures=checked'], ['month=2026-01', 'signatures=checked']],
  ['retention of pattern history', { retention: { events: 40 } }, [], []],
  ['oversightList', { oversightList: { status: 'open', rows: 25 } }, ['status=open'], ['status=open']],
  ['grantChange', { grantChange: { change: 'granted', grantsVersion: 7, viewSensitive: true } }, ['change=granted', 'viewSensitive=true'], ['change=granted', 'viewSensitive=true']],
  ['setting', { setting: { key: 'features.ask', from: true, to: false, version: 2 } }, ['settingBefore=on', 'settingAfter=off', 'settingVersion=2'], ['settingBefore=on', 'settingAfter=off', 'settingVersion=2']],
  ['setting', { setting: { key: 'retention.audit_days', from: 365, to: 90, version: 2 } }, ['settingBefore=365 days', 'settingAfter=90 days', 'settingVersion=2'], ['settingBefore=365 days', 'settingAfter=90 days', 'settingVersion=2']],
  ['limitsChange', { limitsChange: { version: 2, changes: [{ key: 'maxPage', from: 50, to: 20 }] } }, ['limitsVersion=2', 'maxPage=50 to 20'], ['limitsVersion=2', 'maxPage=50 to 20']],
  ['roleChange', { roleChange: { from: null, to: 'viewer' } }, ['fromRole=none', 'toRole=viewer'], ['fromRole=none', 'toRole=viewer']],
  ['membershipChange', { membershipChange: { added: 1, removed: 0 } }, ['added=1', 'removed=0'], ['added=1', 'removed=0']],
  ['ownerTransfer', { ownerTransfer: { from: '0192f000-0000-7000-8000-000000000001', to: '0192f000-0000-7000-8000-000000000002' } }, [], []],
  ['teamChange', { teamChange: { version: 2, removed: 3 } }, ['teamVersion=2', 'removed=3'], ['teamVersion=2', 'removed=3']],
  ['teamChange of a membership', { teamChange: { version: 4, personId: '0192f000-0000-7000-8000-000000000001' } }, ['teamVersion=4', 'personId=0192f000-0000-7000-8000-000000000001'], ['teamVersion=4', 'personId=0192f000-0000-7000-8000-000000000001']],
  ['link', { link: { outcome: 'accepted' } }, ['outcome=accepted'], ['outcome=accepted']],
  ['threadClear', { threadClear: { cleared: false } }, ['cleared=false'], ['cleared=false']],
  ['threadRemoval', { threadRemoval: { rule: 'clear', origin: 'variable' } }, ['threadRule=clear', 'ruleOrigin=variable'], ['threadRule=clear', 'ruleOrigin=variable']],
  ['connectionTest', { connectionTest: { modelRef: 'model-1', outcome: 'ok', durationMs: 12, tokensIn: 3, tokensOut: 'unknown' } }, ['model=model-1', 'outcome=ok', 'durationMs=12', 'tokensIn=3', 'tokensOut=unknown'], ['model=model-1', 'outcome=ok', 'durationMs=12', 'tokensIn=3', 'tokensOut=unknown']],
  ['reason', { reason: 'cancelled' }, ['reason=cancelled'], ['reason=cancelled']],
];

const told = (action: string, stored: unknown, restricted: boolean): string[] => releasedDetails(action, stored, restricted).details.map(({ field, value, role }) => `${role === undefined ? '' : `${role}:`}${field}=${String(value)}`);

describe('the accounts of a transfer', () => {
  const stored = { ownerTransfer: { from: '0192f000-0000-7000-8000-000000000001', to: '0192f000-0000-7000-8000-000000000002' } };

  it.each([false, true])('are released by name, restricted %s, and never by id', (restricted) => {
    const { details } = releasedDetails('user.investigations.transfer', stored, restricted, { from: 'Jordan Pike', to: 'Riley Quinn' });

    expect(details).toEqual([{ field: 'fromAccount', value: 'Jordan Pike' }, { field: 'toAccount', value: 'Riley Quinn' }]);
  });
});

describe('the released details of an event', () => {
  it.each(SHAPES)('of the shape %s, whole and for a restricted reader', (_name, stored, whole, restricted) => {
    expect(auditDetailSchema.safeParse(stored).error?.issues).toBeUndefined();
    expect(told('some.action', stored, false)).toEqual(whole);
    expect(told('some.action', stored, true)).toEqual(restricted);
    expect(releasedDetails('some.action', stored, false).detailsUnavailable).toBe(false);
  });

  it('has a shape for every kind the trail can store', () => {
    const covered = new Set(SHAPES.flatMap(([, stored]) => Object.keys(stored as object)));
    const stored = auditDetailSchema.options.flatMap((option) => Object.keys(option.shape));
    expect(stored.filter((key) => key !== 'clientAddress' && !covered.has(key))).toEqual([]);
  });

  it('names only fields of the contract', () => {
    const fields = SHAPES.flatMap(([, stored]) => releasedDetails('some.action', stored, false).details.map((detail) => detail.field));
    expect(fields.filter((field) => !ADMIN_AUDIT_DETAIL_FIELDS.includes(field))).toEqual([]);
  });

  it('releases a client address on a break-glass sign-in alone', () => {
    const stored = { clientAddress: '192.0.2.7' };
    expect(told('auth.break_glass.signin', stored, true)).toEqual(['clientAddress=192.0.2.7']);
    expect(releasedDetails('auth.signin', stored, false)).toEqual({ details: [], detailsUnavailable: true });
  });

  it.each([{ surprise: { value: 'kept' } }, { counts: { nodes: 'many' } }, { counts: { nodes: 1, edges: 1, missing: 0 }, more: 1 }, 'text', []])('releases nothing of %j and says so', (stored) => {
    expect(releasedDetails('some.action', stored, false)).toEqual({ details: [], detailsUnavailable: true });
  });

  it.each([null, undefined])('says nothing where %s is stored', (stored) => {
    expect(releasedDetails('audit.list', stored, false)).toEqual({ details: [], detailsUnavailable: false });
  });
});

describe('the event of an audit export', () => {
  it('releases the format and kind only', () => {
    const detail = { export: { format: 'csv', kind: 'audit-csv', from: '2026-03-01', to: '2026-03-02', actorId: '0192f000-0000-7000-8000-000000000001', action: 'graph.expand', result: 'denied', rows: 12 } };
    expect(releasedDetails('audit.export.create', detail, true)).toEqual({ details: [{ field: 'format', value: 'csv' }, { field: 'kind', value: 'audit-csv' }], detailsUnavailable: false });
  });
});
