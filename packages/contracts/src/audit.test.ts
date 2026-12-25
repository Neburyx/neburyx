import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { ASSISTANT_STEP_CODES, ASSISTANT_STEP_OUTCOMES, MAX_MAPPING_BYTES, aiAuditDetailSchema, assistantTurnAuditDetailSchema, auditDetailSchema, isAuditDetailOf, isTokenCount, auditTransaction, parseAiAuditDetail, parseAuditDetail, tokenCount, type AiAuditDetail, type AuditDetail, type AuditEvent, type TokenCount } from './audit.js';

const SHA = 'a'.repeat(64);

/** Every field of a detail as a dotted path with what it holds, so that a field or a value only one of two types has shows by name. */
type Paths<T, P extends string = ''> = T extends unknown ? { [K in keyof T & string]-?: [NonNullable<T[K]>] extends [never] ? never : Held<NonNullable<T[K]>, `${P}${K}`> }[keyof T & string] : never;
type Held<V, P extends string> = V extends readonly (infer E)[] ? Held<E, `${P}[]`> : V extends string ? (string extends V ? `${P}:text` : `${P}:${V}`) : V extends number ? `${P}:number` : V extends boolean ? `${P}:boolean` : V extends null ? `${P}:null` : Paths<V, `${P}.`>;
type Parsed = z.infer<typeof auditDetailSchema>;
/** The fields of each shape on its own, so that a field on the wrong shape shows even when another shape has it. */
type Shapes<T> = T extends unknown ? [{ [K in keyof T & string]-?: [NonNullable<T[K]>] extends [never] ? never : K }[keyof T & string]] : never;

describe('the type of a detail and the schema every event store checks it with', () => {
  it('name the same shapes, fields and closed lists; patterns, lengths and limits are the schema\'s alone and no type shows them', () => {
    expectTypeOf<Shapes<AuditDetail>>().toEqualTypeOf<Shapes<Parsed>>();
    expectTypeOf<Exclude<Paths<AuditDetail>, Paths<Parsed>>>().toEqualTypeOf<never>();
    expectTypeOf<Exclude<Paths<Parsed>, Paths<AuditDetail>>>().toEqualTypeOf<never>();
    // and neither requires what the other leaves out
    expectTypeOf<AuditDetail>().toExtend<Parsed>();
    expectTypeOf<Parsed>().toExtend<AuditDetail>();
  });

  it.each(['json', 'csv', 'png'])('take an export in the format %s', (format) => {
    expect(auditDetailSchema.safeParse({ export: { format, entities: 1, relationships: 0, maskedFields: 0 } }).success).toBe(true);
    expect(isAuditDetailOf('export.create', { export: { format } })).toBe(true);
  });

  it('take no other format of an export', () => {
    expect(auditDetailSchema.safeParse({ export: { format: 'pdf' } }).success).toBe(false);
  });
});

const AI = { modelRef: 'model-a', promptId: 'ask-plan', promptVersion: '1', promptSha256: SHA, tokensIn: 12, tokensOut: 'unknown' };

describe('the token count', () => {
  it.each([0, 1, 4096])('is made from the whole number %s', (value) => {
    expect(tokenCount(value)).toBe(value);
    expect(isTokenCount(value)).toBe(true);
  });

  it.each([1.5, -1, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60])('refuses %s', (value) => {
    expect(() => tokenCount(value)).toThrow(RangeError);
    expect(isTokenCount(value)).toBe(false);
  });
});

describe('the AI fields of an audit event', () => {
  it('hold a model reference, a prompt id and version, and whole-number or unknown counts, and nothing else', () => {
    expectTypeOf<AiAuditDetail>().toEqualTypeOf<{
      readonly modelRef: string;
      readonly promptId: string;
      readonly promptVersion: string;
      readonly promptSha256: string;
      readonly runId?: string;
      readonly patternCatalog?: { readonly count: number; readonly sha256: string };
      readonly tokensIn: TokenCount | 'unknown';
      readonly tokensOut: TokenCount | 'unknown';
      readonly cacheReadTokens?: TokenCount | 'unknown';
      readonly cacheWriteTokens?: TokenCount | 'unknown';
      readonly failure?: { readonly errorClass: string; readonly errorCode?: string; readonly errorType?: string };
    }>();
    const detail: AuditDetail = { ai: { modelRef: 'm', promptId: 'p', promptVersion: '1', promptSha256: SHA, tokensIn: tokenCount(3), tokensOut: 'unknown' } };
    expect(detail.ai?.tokensIn).toBe(3);
  });

  it('refuse, at compile time, a cut beside another member of the detail, as the strict schema does', () => {
    // @ts-expect-error a cut is a detail of its own
    const mixed: AuditDetail = { cut: { values: 1, limit: 8 }, counts: { nodes: 1, edges: 0, missing: 0 } };
    expect(auditDetailSchema.safeParse(mixed).success).toBe(false);
  });

  it('refuse, at compile time, a plain number, a decimal, any other text and any further member', () => {
    // @ts-expect-error a plain number is not a token count
    const plain: AiAuditDetail = { modelRef: 'm', promptId: 'p', promptVersion: '1', promptSha256: SHA, tokensIn: 1, tokensOut: 'unknown' };
    // @ts-expect-error a decimal is not a token count
    const decimal: AiAuditDetail = { modelRef: 'm', promptId: 'p', promptVersion: '1', promptSha256: SHA, tokensIn: 1.5, tokensOut: 'unknown' };
    // @ts-expect-error only unknown is allowed as text
    const text: AiAuditDetail = { modelRef: 'm', promptId: 'p', promptVersion: '1', promptSha256: SHA, tokensIn: 'many', tokensOut: 'unknown' };
    // @ts-expect-error a prompt has no place in the event
    const withPrompt: AiAuditDetail = { modelRef: 'm', promptId: 'p', promptVersion: '1', promptSha256: SHA, tokensIn: tokenCount(1), tokensOut: 'unknown', prompt: 'x' };
    // @ts-expect-error a summary has no place in the event
    const withSummary: AuditDetail = { ai: { modelRef: 'm', promptId: 'p', promptVersion: '1', promptSha256: SHA, tokensIn: tokenCount(1), tokensOut: 'unknown', summary: 'x' } };
    // @ts-expect-error the hash of the prompt text is required
    const noHash: AiAuditDetail = { modelRef: 'm', promptId: 'p', promptVersion: '1', tokensIn: tokenCount(1), tokensOut: 'unknown' };
    expect([plain, decimal, text, withPrompt, withSummary, noHash]).toHaveLength(6);
  });

  it('keep the other detail shapes apart: a detail holds one of the five', () => {
    // @ts-expect-error a detail is one shape, not two
    const both: AuditDetail = { reason: 'timeout', ai: { modelRef: 'm', promptId: 'p', promptVersion: '1', promptSha256: SHA, tokensIn: 'unknown', tokensOut: 'unknown' } };
    expect(both).toBeDefined();
  });

  it.each(['claude-sonnet-5-5', 'ask-plan', '2026-11-12', 'v1.2', 'provider:model/name'])('accept the code %s as a label', (code) => {
    expect(parseAiAuditDetail({ ...AI, modelRef: code }).modelRef).toBe(code);
  });

  it.each([['a missing hash', { ...AI, promptSha256: undefined }], ['upper-case digits', { ...AI, promptSha256: 'A'.repeat(64) }], ['63 digits', { ...AI, promptSha256: 'a'.repeat(63) }], ['65 digits', { ...AI, promptSha256: 'a'.repeat(65) }], ['text that is not hexadecimal', { ...AI, promptSha256: 'g'.repeat(64) }]])('refuses %s as the prompt hash', (_name, value) => {
    expect(aiAuditDetailSchema.safeParse(value).success).toBe(false);
  });

  it('hold an optional run id that is a UUID, and refuse any other text as one', () => {
    const runId = '0192f000-0000-7000-8000-000000000042';
    expect(parseAiAuditDetail({ ...AI, runId }).runId).toBe(runId);
    expect(parseAiAuditDetail(AI)).not.toHaveProperty('runId');
    for (const bad of ['not-a-uuid', '', 'x'.repeat(200), 42]) expect(aiAuditDetailSchema.safeParse({ ...AI, runId: bad }).success).toBe(false);
  });

  it('are parsed strictly: an unknown key, a text count, a decimal and a negative number are refused', () => {
    expect(parseAiAuditDetail(AI)).toEqual(AI);
    for (const bad of [{ ...AI, modelRef: 'a prompt with spaces' }, { ...AI, promptId: 'line\nbreak' }, { ...AI, promptVersion: 'x'.repeat(201) }, { ...AI, prompt: 'x' }, { ...AI, tokensIn: 'many' }, { ...AI, tokensIn: 1.5 }, { ...AI, tokensOut: -1 }, { ...AI, modelRef: '' }, { ...AI, tokensIn: undefined }]) {
      expect(aiAuditDetailSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('the detail of an audit event', () => {
  it.each([
    { reason: 'cancelled' },
    { reason: 'ai-off' },
    { reason: 'no-provider' },
    { target: 'entity', type: 'person' },
    { counts: { nodes: 2, edges: 1, missing: 0 } },
    { export: { format: 'csv', entities: 3, maskedFields: 1 } },
    { export: { format: 'json', refusal: 'access-changed' } },
    { ai: AI },
    { clientAddress: '203.0.113.24' },
    { clientAddress: '2001:db8::24' },
    { rebind: { identityHash: 'a'.repeat(64), investigations: 11, oldIdentityHashes: Array.from({ length: 10 }, () => 'b'.repeat(64)), oldIdentityHashCount: 11 } },
    { oversightList: { status: 'closed', rows: 25 } },
  ])('accepts the shape %j', (detail) => {
    expect(parseAuditDetail(detail)).toEqual(detail);
  });

  it.each([
    { text: 'x' },
    { clientAddress: 'host.example.test' },
    { clientAddress: '203.0.113.24', reason: 'timeout' },
    { reason: 'cancelled', prompt: 'x' },
    { reason: 'other' },
    { reason: 'ai-off', text: 'x' },
    { counts: { nodes: 1.5, edges: 1, missing: 0 } },
    { counts: { nodes: -1, edges: 1, missing: 0 } },
    { export: { format: 'csv', fileName: 'a.csv' } },
    { ai: { ...AI, summary: 'x' } },
    { reason: 'timeout', ai: AI },
    { rebind: { identityHash: 'a'.repeat(64), investigations: 11, oldIdentityHashes: Array.from({ length: 11 }, () => 'b'.repeat(64)), oldIdentityHashCount: 11 } },
    { rebind: { identityHash: 'a'.repeat(64), investigations: 1, oldIdentityHashes: ['neo4j://host.example.test'], oldIdentityHashCount: 1 } },
    { rebind: { identityHash: 'a'.repeat(64), investigations: 1, oldIdentityHashes: ['b'.repeat(64)], oldIdentityHashCount: 1, uri: 'x' } },
    { oversightList: { status: 'open', rows: 1, q: 'a name' } },
    { oversightList: { status: 'deleted', rows: 1 } },
  ])('refuses %j', (detail) => {
    expect(auditDetailSchema.safeParse(detail).success).toBe(false);
  });
});

describe('the audit event', () => {
  it('keeps the new columns optional, so the events of the existing writers are unchanged', () => {
    const event: AuditEvent = { actorId: 'a', actorRole: 'viewer', action: 'graph.expand', result: 'success', traceId: 't' };
    const full: AuditEvent = { ...event, sourceId: 's', investigationId: 'i', resourceType: 'entity', resourceRef: 'person:1', detail: { reason: 'timeout' } };
    expect([event, full]).toHaveLength(2);
  });
});

describe('the cache counts of an AI audit detail', () => {
  it('hold a count or unknown, and an event written without them still parses', () => {
    expect(parseAiAuditDetail(AI)).toEqual(AI);
    expect(parseAiAuditDetail({ ...AI, cacheReadTokens: 300, cacheWriteTokens: 'unknown' })).toEqual({ ...AI, cacheReadTokens: 300, cacheWriteTokens: 'unknown' });
    expect(parseAiAuditDetail({ ...AI, cacheReadTokens: 0, cacheWriteTokens: 0 })).toMatchObject({ cacheReadTokens: 0, cacheWriteTokens: 0 });
  });

  it.each([[-1], [1.5], ['many'], [null]])('refuses %s as a cache count', (value) => {
    expect(aiAuditDetailSchema.safeParse({ ...AI, cacheReadTokens: value }).success).toBe(false);
    expect(aiAuditDetailSchema.safeParse({ ...AI, cacheWriteTokens: value }).success).toBe(false);
  });
});

describe('the fields the audit detail of a call no longer holds', () => {
  it('refuses the hash of filled instructions and the names of pii properties sent', () => {
    expect(aiAuditDetailSchema.safeParse({ ...AI, instructionsSha256: 'b'.repeat(64) }).success).toBe(false);
    expect(aiAuditDetailSchema.safeParse({ ...AI, piiPropertiesSent: ['person.phone'] }).success).toBe(false);
  });
});

describe('the audit detail of a saved pattern', () => {
  const base = { modelRef: 'm', promptId: 'ask.plan', promptVersion: '4', promptSha256: 'a'.repeat(64), tokensIn: 1, tokensOut: 2 };

  it('may say how many patterns a call offered and the hash of the text, and no more', () => {
    expect(parseAiAuditDetail({ ...base, patternCatalog: { count: 2, sha256: 'b'.repeat(64) } })).toMatchObject({ patternCatalog: { count: 2, sha256: 'b'.repeat(64) } });
    expect(parseAiAuditDetail(base)).not.toHaveProperty('patternCatalog');
    expect(() => parseAiAuditDetail({ ...base, patternCatalog: { count: 0, sha256: 'b'.repeat(64) } })).toThrow();
    expect(() => parseAiAuditDetail({ ...base, patternCatalog: { count: 1, sha256: 'b'.repeat(64), text: 'x' } })).toThrow();
  });
});

describe('the detail of a file-query run', () => {
  it('holds the intent and the hash of its query, and for a cancelled or timed-out read the reason', () => {
    expect(parseAuditDetail({ fileQuery: { intent: 'who-knows', queryHash: SHA.replace(/a/g, 'b') } })).toEqual({ fileQuery: { intent: 'who-knows', queryHash: SHA.replace(/a/g, 'b') } });
    expect(parseAuditDetail({ fileQuery: { intent: 'who-knows', queryHash: SHA.replace(/a/g, 'b') }, reason: 'timeout' }).reason).toBe('timeout');
    expect(parseAuditDetail({ fileQuery: {} })).toEqual({ fileQuery: {} });
  });

  it.each([
    ['another field in it', { fileQuery: { intent: 'x', value: 'Pat' } }],
    ['a field beside it', { fileQuery: { intent: 'x' }, counts: { nodes: 1, edges: 0, missing: 0 } }],
    ['an intent that is not a name', { fileQuery: { intent: 'MATCH (n) RETURN n' } }],
    ['a hash that is not a SHA-256', { fileQuery: { queryHash: 'abc' } }],
    ['a reason that is not one of the two', { fileQuery: { intent: 'x' }, reason: 'failed' }],
  ])('refuses %s', (_name, detail) => {
    expect(auditDetailSchema.safeParse(detail).success).toBe(false);
  });
});

describe('the case summary audit detail', () => {
  const detail = { elements: 12, elementsSha256: SHA, calls: 2, modelRef: 'claude-sonnet-5-5', promptId: 'case-summary', promptVersion: '1', instructionsSha256: SHA, outcome: 'ok' };

  it('accepts counts, hashes, the model and prompt and an outcome', () => {
    expect(parseAuditDetail({ summary: detail })).toEqual({ summary: detail });
    expect(auditDetailSchema.safeParse({ summary: { elements: 0, elementsSha256: SHA, calls: 0, outcome: 'unavailable' } }).success).toBe(true);
  });

  it('accepts the counts of the sentences kept and removed, and the outcomes partial and unsupported', () => {
    expect(auditDetailSchema.safeParse({ summary: { ...detail, outcome: 'partial', sentencesKept: 2, sentencesRemoved: 1 } }).success).toBe(true);
    expect(auditDetailSchema.safeParse({ summary: { ...detail, outcome: 'unsupported', sentencesKept: 0, sentencesRemoved: 0 } }).success).toBe(true);
    expect(auditDetailSchema.safeParse({ summary: { ...detail, sentencesKept: -1 } }).success).toBe(false);
  });

  it.each([
    ['a field of text', { ...detail, text: 'a sentence' }],
    ['an outcome that is not one', { ...detail, outcome: 'guilty' }],
    ['a hash that is not a hash', { ...detail, elementsSha256: 'not-a-hash' }],
    ['a count that is not a count', { ...detail, calls: -1 }],
    ['a model reference with a space', { ...detail, modelRef: 'a model name' }],
  ])('refuses %s', (_name, value) => {
    expect(auditDetailSchema.safeParse({ summary: value }).success).toBe(false);
  });
});

describe('the closing event of an assistant turn', () => {
  const MINIMAL = { outcome: 'refused', modelCalls: 0 };
  const FULL = { route: 'ask', outcome: 'answered', intent: 'widgetById', templateId: 'entity', paramsHash: SHA, steps: 1, citedElements: 2, modelCalls: 1, modelRef: 'model-a', promptId: 'assistant.route', promptVersion: '1', instructionsSha256: SHA, tokensIn: 20, tokensOut: 'unknown', runId: '01939999-0000-7000-8000-0000000000ff' };
  const parses = (turn: unknown): boolean => auditDetailSchema.safeParse({ turn }).success;

  it('takes property values sent as a boolean only, never a value', () => {
    expect(parses({ ...MINIMAL, modelCalls: 1, propertyValuesSent: true })).toBe(true);
    expect(parses({ ...MINIMAL, modelCalls: 1, propertyValuesSent: false })).toBe(true);
    for (const bad of ['true', 1, 0, null, { amount: 4200 }, 'Name-1']) expect(parses({ ...MINIMAL, modelCalls: 1, propertyValuesSent: bad })).toBe(false);
  });

  it('takes the table form with counts only, and refuses any other form or a count that is not a count', () => {
    expect(parses({ ...MINIMAL, outcome: 'answered', form: 'table', tableRowsShown: 3, tableRowsDropped: 1, tableRowsNotShown: 2 })).toBe(true);
    expect(parses({ ...MINIMAL, outcome: 'answered', listItemsShown: 3, listItemsDropped: 1 })).toBe(true);
    expect(parses({ ...MINIMAL, outcome: 'answered', listItemsShown: -1 })).toBe(false);
    expect(parses({ ...MINIMAL, outcome: 'answered', listItems: ['text'] })).toBe(false);
    for (const bad of [{ form: 'list' }, { form: 'table', tableRowsShown: -1 }, { form: 'table', tableRowsShown: 'three' }, { form: 'table', tableRowsDropped: 1.5 }, { form: 'table', cells: ['x'] }, { form: 'table', title: 'Accounts' }]) expect(parses({ ...MINIMAL, ...bad })).toBe(false);
  });

  it('takes the minimal and the full shape', () => {
    expect(parses(MINIMAL)).toBe(true);
    expect(parses(FULL)).toBe(true);
    expect(parseAuditDetail({ turn: FULL })).toEqual({ turn: FULL });
  });

  it('takes the number of selected elements the turn kept, and nothing of them', () => {
    expect(parses({ ...FULL, selectedElements: 2 })).toBe(true);
    expect(parses({ ...FULL, selectedElements: 0 })).toBe(true);
  });

  it.each([
    ['no outcome', { modelCalls: 0 }],
    ['no count of calls', { outcome: 'answered' }],
    ['an unknown outcome', { ...MINIMAL, outcome: 'done' }],
    ['a further member', { ...MINIMAL, message: 'x' }],
    ['a free string as a cause', { ...MINIMAL, cause: 'a sentence with spaces' }],
    ['a fractional count', { ...MINIMAL, citedElements: 1.5 }],
    ['a fractional count of selected elements', { ...MINIMAL, selectedElements: 1.5 }],
    ['a negative count of selected elements', { ...MINIMAL, selectedElements: -1 }],
    ['a selected element given as a key', { ...MINIMAL, selectedElements: ['n1'] }],
    ['a negative count', { ...MINIMAL, steps: -1 }],
    ['a plain decimal token count', { ...MINIMAL, tokensIn: 1.5 }],
    ['a malformed hash', { ...MINIMAL, paramsHash: 'abc' }],
    ['a malformed instructions hash', { ...MINIMAL, instructionsSha256: 'A'.repeat(64) }],
    ['a malformed run id', { ...MINIMAL, runId: 'run-1' }],
    ['a template that is not in the catalog', { ...MINIMAL, templateId: 'free-text' }],
  ])('refuses %s', (_name, turn) => {
    expect(parses(turn)).toBe(false);
  });

  it('keeps unknown tokens and an absent count absent', () => {
    expect(parseAuditDetail({ turn: { ...MINIMAL, tokensIn: 'unknown' } })).toEqual({ turn: { ...MINIMAL, tokensIn: 'unknown' } });
    expect(Object.keys(assistantTurnAuditDetailSchema.parse(MINIMAL))).toEqual(['outcome', 'modelCalls']);
  });
});

describe('the run id of the Ask event of an assistant turn', () => {
  const ASKED = { intent: 'widgetById', kind: 'template', outcome: 'complete', templateId: 'entity', paramsHash: SHA, rowCount: 1 };

  it('is an optional UUID of the askRun detail', () => {
    expect(auditDetailSchema.safeParse({ askRun: ASKED }).success).toBe(true);
    expect(auditDetailSchema.safeParse({ askRun: { ...ASKED, runId: '01939999-0000-7000-8000-0000000000ff' } }).success).toBe(true);
    expect(auditDetailSchema.safeParse({ askRun: { ...ASKED, runId: 'run-1' } }).success).toBe(false);
  });
});

describe('the detail of a cleared thread', () => {
  it('holds one boolean and nothing else', () => {
    expect(parseAuditDetail({ threadClear: { cleared: true } })).toEqual({ threadClear: { cleared: true } });
    expect(parseAuditDetail({ threadClear: { cleared: false } })).toEqual({ threadClear: { cleared: false } });
    for (const detail of [{ threadClear: {} }, { threadClear: { cleared: 1 } }, { threadClear: { cleared: true, turns: 2 } }, { threadClear: { cleared: true, text: 'x' } }, { threadClear: { cleared: true }, turn: { route: 'ask' } }]) expect(auditDetailSchema.safeParse(detail).success).toBe(false);
  });
});

describe('the cause of the Ask event', () => {
  const RUN = { intent: 'widgetById', kind: 'query', outcome: 'failed', querySha256: SHA };
  const parses = (outcome: string, cause: string): boolean => auditDetailSchema.safeParse({ askRun: { ...RUN, outcome, cause } }).success;

  it.each(['unknown-intent', 'nothing-found', 'continue-invalid', 'invalid-request', 'query-timeout', 'internal-error'])('still reads %s, as stored before', (cause) => {
    expect(parses('failed', cause)).toBe(true);
    expect(parses('refused', cause)).toBe(true);
  });

  it.each(['file-query-text', 'file-query-intent', 'file-query-values', 'file-query-result', 'file-query-masked'])('reads %s, the rule by which the gate refused a file query', (cause) => {
    expect(parses('refused', cause)).toBe(true);
    expect(parseAuditDetail({ askRun: { ...RUN, outcome: 'refused', cause } })).toEqual({ askRun: { ...RUN, outcome: 'refused', cause } });
  });

  it('refuses any other cause', () => {
    expect(parses('refused', 'file-query-other')).toBe(false);
    expect(parses('refused', 'pattern-limit')).toBe(false);
  });
});

describe('the detail of one step of an agent turn', () => {
  const ran = { stepId: 'step-1', dispatchId: 'tool-1', tool: 'expand', kind: 'read', operation: 'expand', parameters: [{ name: 'ref', sha256: SHA }, { name: 'limit', count: 25 }], outcome: 'ok', coverage: ['exact', 'lowerBound'], cost: { reads: 1, pages: 1, rows: 25, timeMs: 40 } };
  const refusedBeforeDispatch = { stepId: 'step-2', dispatchId: 'tool-1', tool: 'expand', kind: 'read', outcome: 'over-ceiling', ceiling: 'steps', cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 } };
  const parses = (step: unknown): boolean => auditDetailSchema.safeParse({ step }).success;

  it('holds ids, names, counts, hashes and labels for a step that ran and for one refused before dispatch', () => {
    expect(parseAuditDetail({ step: ran })).toEqual({ step: ran });
    expect(parses(refusedBeforeDispatch)).toBe(true);
    expect(parses({ ...ran, checkId: 'check-1', lists: [{ listId: 'list-1', sha256: SHA }] })).toBe(true);
    expect(parses({ ...refusedBeforeDispatch, outcome: 'invalid-arguments', ceiling: undefined, fields: ['actor', 'limit'] })).toBe(true);
  });

  it('holds a step that waited for the analyst\'s decision: an outcome that read an estimate, named no ceiling and no field, and is not a refusal before dispatch', () => {
    const waited = { ...ran, outcome: 'waited', coverage: ['lowerBound'], cost: { reads: 1, pages: 1, rows: 0, timeMs: 12 } };
    expect(parseAuditDetail({ step: waited })).toEqual({ step: waited });
    expect(parses({ ...waited, ceiling: 'steps' })).toBe(false);
    expect(parses({ ...waited, fields: ['actor'] })).toBe(false);
    expect(parses({ ...waited, kind: undefined })).toBe(false);
    expect(ASSISTANT_STEP_OUTCOMES).toContain('waited');
  });

  it('holds a step stopped by the run\'s Cancel or its time limit as an outcome of its own, with the cost it had and no ceiling or field', () => {
    for (const outcome of ['cancelled', 'deadline']) {
      const stopped = { ...ran, outcome, cost: { reads: 1, pages: 0, rows: 0, timeMs: 12 } };
      expect(parseAuditDetail({ step: stopped })).toEqual({ step: stopped });
      expect(parses({ ...stopped, fields: ['actor'] })).toBe(false);
      expect(ASSISTANT_STEP_OUTCOMES).toContain(outcome);
    }
    expect(parses({ ...ran, outcome: 'aborted' })).toBe(false);
  });

  it('refuses a list of completion codes that holds an unknown code, a value-like text, a repeat, an empty list or more than eight, and a code outside the list on any step', () => {
    const analysis = { ...ran, tool: 'find_cycles', kind: 'analysis', parameters: [{ name: 'inputNodes', count: 3, quality: 'exact' }] };
    for (const codes of [['not-a-code'], ['limit-steps', 'a value 42'], ['limit-steps', 'limit-steps'], [], ['x'.repeat(300)], ['cancelled', 'deadline', 'limit-elements', 'limit-edges', 'limit-path-length', 'limit-cycles', 'limit-steps', 'member-data-unavailable', 'input-empty']]) {
      expect(parses({ ...analysis, outcome: 'refused', codes })).toBe(false);
    }
    expect(parses({ ...analysis, codes: 'limit-steps' })).toBe(false);
    expect(parses({ ...analysis, codes: [3] })).toBe(false);
  });

  it('holds the completion codes of a result in the optional `codes` list, and leaves an event without them as it was', () => {
    const analysis = { ...ran, tool: 'flow_summary', kind: 'analysis', outcome: 'partial', coverage: ['exact', 'lowerBound'], cost: { reads: 0, pages: 0, rows: 0, timeMs: 7 } };
    const withCodes = { ...analysis, codes: ['fan-limit-steps', 'rapid-movement-deadline'] };
    expect(parseAuditDetail({ step: withCodes })).toEqual({ step: withCodes });
    expect(parseAuditDetail({ step: analysis })).toEqual({ step: analysis });
    expect(parseAuditDetail({ step: ran })).toEqual({ step: ran });
    for (const code of ['cancelled', 'deadline', 'limit-elements', 'limit-edges', 'limit-path-length', 'limit-cycles', 'limit-steps', 'input-empty', 'unexpected-error', 'not-readable', 'view-keys', 'output-mismatch', 'invalid-result', 'budget', 'groups-cut', 'members-cut']) expect(ASSISTANT_STEP_CODES).toContain(code);
    expect(new Set(ASSISTANT_STEP_CODES).size).toBe(ASSISTANT_STEP_CODES.length);
  });

  it('labels a count with its quality, and never a hash or an unknown quality', () => {
    const withParameters = (parameters: unknown[]) => parses({ ...ran, parameters });
    expect(withParameters([{ name: 'matches', count: 3, quality: 'lowerBound' }, { name: 'screened', count: 2, quality: 'exact' }])).toBe(true);
    expect(withParameters([{ name: 'ref', sha256: SHA, quality: 'exact' }])).toBe(false);
    expect(withParameters([{ name: 'matches', count: 3, quality: 'about' }])).toBe(false);
  });

  it('holds the names of the mapping a step used, as a parameter of its own kind: names only, never with a count or a hash, and never a value', () => {
    expect(parses({ ...ran, parameters: [{ name: 'searchProperty', names: ['accountNumber'] }] })).toBe(true);
    for (const names of [[], ['a name with spaces'], ['x'.repeat(201)]]) expect(parses({ ...ran, parameters: [{ name: 'searchProperty', names }] })).toBe(false);
    expect(parses({ ...ran, parameters: [{ name: 'searchProperty', names: ['code'], count: 1 }] })).toBe(false);
    expect(parses({ ...ran, parameters: [{ name: 'searchProperty', names: ['code'], sha256: SHA }] })).toBe(false);
  });

  it('names no tool kind for a tool that was not offered, and requires one for every other step', () => {
    const { kind: _kind, ceiling: _ceiling, ...rest } = refusedBeforeDispatch;
    expect(parses({ ...rest, tool: 'unknown', dispatchId: 'none', outcome: 'not-offered' })).toBe(true);
    expect(parses({ ...rest, kind: 'read', outcome: 'not-offered' })).toBe(false);
    expect(parses(rest)).toBe(false);
  });

  it('refuses a field that could carry a value, a free string and an unknown field', () => {
    for (const bad of [{ ...ran, value: 'Pat' }, { ...ran, tool: 'a tool with spaces' }, { ...ran, parameters: [{ name: 'ref', value: 'a-1' }] }, { ...ran, parameters: [{ name: 'ref', text: 'Pat', count: 1 }] }, { ...ran, cost: { ...ran.cost, bytes: 1 } }, { ...ran, lists: [{ listId: 'list-1', sha256: SHA, name: 'Watch' }] }, { ...ran, outcome: 'completed' }, { ...ran, cost: { ...ran.cost, reads: -1 } }]) expect(parses(bad)).toBe(false);
    expect(auditDetailSchema.safeParse({ step: ran, turn: { outcome: 'answered', modelCalls: 0 } }).success).toBe(false);
  });

  it('refuses a step whose parts do not agree', () => {
    for (const bad of [
      { ...ran, parameters: [{ name: 'ref' }] },
      { ...ran, parameters: [{ name: 'ref', count: 1, sha256: SHA }] },
      { ...ran, ceiling: 'steps' },
      { ...refusedBeforeDispatch, ceiling: undefined },
      { ...ran, outcome: 'invalid-arguments' },
      { ...ran, fields: ['limit'] },
      { ...refusedBeforeDispatch, operation: 'expand' },
      { ...refusedBeforeDispatch, cost: { reads: 1, pages: 0, rows: 0, timeMs: 0 } },
    ]) expect(parses(bad)).toBe(false);
  });
});

describe('the detail of an outside lookup', () => {
  const SEND_ID = '0192f000-0000-7000-8000-0000000000a1';
  const send = { phase: 'send', sendId: SEND_ID, destinationId: 'outside-one', parameters: ['subject_name', 'subject_code'], payloadHash: SHA };
  const outcome = { phase: 'outcome', sendId: SEND_ID, outcome: 'found', sizeBytes: 120 };
  const parsesLookup = (lookup: unknown): boolean => auditDetailSchema.safeParse({ lookup }).success;

  it('reads the four phases, each with the identifiers, names, hash, outcome and size it is for', () => {
    expect(parsesLookup(send)).toBe(true);
    expect(parsesLookup(outcome)).toBe(true);
    expect(parsesLookup({ ...outcome, outcome: 'unavailable', code: 'invalid-answer', sizeBytes: 0 })).toBe(true);
    expect(parsesLookup({ phase: 'unconfirmed', sendId: SEND_ID, outcome: 'timed-out' })).toBe(true);
    expect(parsesLookup({ phase: 'approval', reason: 'denied', destinationId: 'outside-one' })).toBe(true);
    expect(parsesLookup({ phase: 'approval', reason: 'used-up' })).toBe(true);
    expect(parseAuditDetail({ lookup: send })).toEqual({ lookup: send });
  });

  it('refuses a value, a returned text, a URL, a free string and an unknown field', () => {
    for (const bad of [
      { ...send, value: 'Ana' },
      { ...send, url: 'https://lookup.example.test/v1/check' },
      { ...send, parameters: ['Subject Name'] },
      { ...send, parameters: [] },
      { ...send, destinationId: 'Outside One' },
      { ...send, payloadHash: 'abc' },
      { ...send, sendId: 'not-a-uuid' },
      { ...outcome, text: 'returned text' },
      { ...outcome, outcome: 'maybe' },
      { ...outcome, sizeBytes: -1 },
      { ...outcome, sizeBytes: 1.5 },
      { phase: 'approval', reason: 'because I said so' },
      { phase: 'other' },
    ]) expect(parsesLookup(bad)).toBe(false);
    expect(auditDetailSchema.safeParse({ lookup: send, summary: {} }).success).toBe(false);
  });

  it('refuses an outcome whose parts do not agree', () => {
    expect(parsesLookup({ ...outcome, outcome: 'unavailable' })).toBe(false);
    expect(parsesLookup({ ...outcome, code: 'invalid-answer' })).toBe(false);
    expect(parsesLookup({ ...outcome, outcome: 'unavailable', code: 'any text at all' })).toBe(false);
  });
});

describe('what waits for the commit of a transaction', () => {
  const waiting = () => {
    const held = auditTransaction(() => Promise.resolve());
    const ran: string[] = [];
    held.transaction.afterCommit?.(() => ran.push('copy'));
    return { held, ran };
  };

  it('runs once on COMMIT, however often the commit is reported', () => {
    const { held, ran } = waiting();
    expect(ran).toEqual([]);
    expect(held.committed('COMMIT')).toBe(true);
    held.committed('COMMIT');
    expect(ran).toEqual(['copy']);
  });

  it.each(['ROLLBACK', undefined])('never runs when the COMMIT answers %s', (command) => {
    const { held, ran } = waiting();
    expect(held.committed(command)).toBe(false);
    held.committed('COMMIT');
    expect(ran).toEqual([]);
  });

  it('keeps a committed change a success when one of them throws, and still runs the others', () => {
    const { held, ran } = waiting();
    held.transaction.afterCommit?.(() => {
      throw new Error('closed');
    });
    held.transaction.afterCommit?.(() => ran.push('next'));
    expect(() => held.committed('COMMIT')).not.toThrow();
    expect(ran).toEqual(['copy', 'next']);
  });
});

describe('the detail of a change of recorded type rules', () => {
  const none = { entities: [], relationships: [] };
  const change = { hidden: { entities: ['member'], relationships: ['OWNS'] }, shown: none };
  const accepts = (typeRules: unknown) => auditDetailSchema.safeParse({ typeRules }).success;

  it('holds for each role the type names newly hidden and newly shown, and nothing else', () => {
    const typeRules = { viewer: change, investigator: { hidden: none, shown: none } };
    expect(auditDetailSchema.parse({ typeRules })).toEqual({ typeRules });
    for (const wrong of [{}, { auditor: change }, { viewer: { hidden: none } }, { viewer: { ...change, labels: ['Person'] } }, { viewer: { hidden: { ...none, labels: [] }, shown: none } }, { viewer: { hidden: { entities: [''], relationships: [] }, shown: none } }]) expect(accepts(wrong)).toBe(false);
    expect(auditDetailSchema.safeParse({ typeRules, sourceId: 'demo' }).success).toBe(false);
  });

  it('takes a name, and a list of names, as long as a mapping file may be, and none longer', () => {
    const hidden = (entities: readonly string[]) => ({ viewer: { hidden: { entities, relationships: [] }, shown: none } });
    expect(accepts(hidden(['a'.repeat(MAX_MAPPING_BYTES)]))).toBe(true);
    expect(accepts(hidden(['a'.repeat(MAX_MAPPING_BYTES + 1)]))).toBe(false);
    expect(accepts(hidden(Array.from({ length: MAX_MAPPING_BYTES }, () => 'a')))).toBe(true);
    expect(accepts(hidden(Array.from({ length: MAX_MAPPING_BYTES + 1 }, () => 'a')))).toBe(false);
  });
});

describe('the detail of a change of grants', () => {
  it('holds what was done and the version of the grants after it, and nothing else', () => {
    for (const change of ['granted', 'revoked', 'sensitive-on', 'sensitive-off']) {
      const grantChange = { change, grantsVersion: 3, viewSensitive: change !== 'revoked' };
      expect(auditDetailSchema.parse({ grantChange })).toEqual({ grantChange });
    }
    for (const grantChange of [{ change: 'granted', grantsVersion: 1 }, { change: 'moved', grantsVersion: 1, viewSensitive: false }, { change: 'granted', grantsVersion: -1, viewSensitive: false }, { change: 'granted', grantsVersion: 1, viewSensitive: false, sourceId: 'alpha' }]) expect(auditDetailSchema.safeParse({ grantChange }).success).toBe(false);
  });
});

describe('the detail of a role change', () => {
  it('takes the field keys of a reveal of personal data and nothing else with them', () => {
    const sensitiveAccess = { fields: ['person.email', 'person.phone'] };
    expect(auditDetailSchema.parse({ sensitiveAccess })).toEqual({ sensitiveAccess });
    for (const wrong of [{}, { fields: [''] }, { fields: 'person.email' }, { ...sensitiveAccess, values: ['ivo@example.test'] }, { ...sensitiveAccess, stableId: 'p-1' }]) expect(auditDetailSchema.safeParse({ sensitiveAccess: wrong }).success).toBe(false);
  });

  it('holds the role before and after, each a role or none, and nothing else', () => {
    for (const roleChange of [{ from: null, to: 'viewer' }, { from: 'administrator', to: null }]) expect(auditDetailSchema.parse({ roleChange })).toEqual({ roleChange });
    for (const roleChange of [{ from: null }, { from: 'root', to: null }, { from: null, to: 'viewer', groups: ['admins'] }]) expect(auditDetailSchema.safeParse({ roleChange }).success).toBe(false);
  });
});

describe('the detail of a membership change', () => {
  it('holds the counts added and removed and nothing else', () => {
    for (const membershipChange of [{ added: 2, removed: 0 }, { added: 0, removed: 1 }]) expect(auditDetailSchema.parse({ membershipChange })).toEqual({ membershipChange });
    for (const membershipChange of [{ added: 1 }, { added: -1, removed: 0 }, { added: 1.5, removed: 0 }, { added: 1, removed: 0, groups: ['admins'] }]) expect(auditDetailSchema.safeParse({ membershipChange }).success).toBe(false);
  });

  it('is never the shape of a role change as well, to the type or the schema', () => {
    // @ts-expect-error one shape at a time
    const both: AuditDetail = { roleChange: { from: null, to: null }, membershipChange: { added: 0, removed: 0 } };
    expect(auditDetailSchema.safeParse(both).success).toBe(false);
  });

  it('nor the shape of counts, of a reason or of a run of a list, to the type or the schema', () => {
    const membershipChange = { added: 0, removed: 0 };
    // @ts-expect-error one shape at a time
    const counts: AuditDetail = { membershipChange, counts: { nodes: 0, edges: 0, missing: 0 } };
    // @ts-expect-error one shape at a time
    const reason: AuditDetail = { membershipChange, reason: 'timeout' };
    // @ts-expect-error one shape at a time
    const cut: AuditDetail = { membershipChange, cut: { values: 1, limit: 1 } };
    for (const both of [counts, reason, cut]) expect(auditDetailSchema.safeParse(both).success).toBe(false);
  });
});

describe('the detail of the events the retention writes in the database', () => {
  const accepts = (retention: unknown): boolean => auditDetailSchema.safeParse({ retention }).success;

  it('takes a removed month and a count of pattern history, and nothing beside them', () => {
    for (const retention of [{ month: '2026-02', events: 0, signatures: 'checked' }, { month: '2026-02', events: 12, signatures: 'not-checked-no-key' }, { events: 3 }]) expect(accepts(retention)).toBe(true);
    for (const retention of [{ month: '2026-2', events: 1, signatures: 'checked' }, { month: '2026-02', events: 1, signatures: 'skipped' }, { month: '2026-02', events: -1, signatures: 'checked' }, { events: 1.5 }, { events: 1, month: '2026-02' }]) expect(accepts(retention)).toBe(false);
  });
});
