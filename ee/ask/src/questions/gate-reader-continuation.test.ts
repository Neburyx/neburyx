import { createHmac } from 'node:crypto';
import { ASK_CONTINUE_LIFETIME_MS, askRunResultSchema, type AskRun, type AskRunInput } from '@neburyx/contracts';
import { createGateReader, type GateOperation } from '@neburyx/ee-ai-runtime';
import { describe, expect, it } from 'vitest';
import { issueContinueToken, verifyContinueToken, type ContinueBinding } from './continue-token.js';

/** The host seam of a continuation: the signed token of Ask, issued on the first request and verified by the host for the operation, version and parameters of the next, with the real signer and verifier and a reader built for each request. */
const sign = (text: string): string => createHmac('sha256', 'a-key').update(text).digest('hex');
const NOW = 1_800_000_000_000;
const VERSION = '1.0.0';
const ref = { entityType: 'Item', stableId: 'a-1' };
const heavy: AskRun = {
  status: 'ok',
  result: askRunResultSchema.parse({ templateId: 'linked-entities', result: { status: 'heavy', templateId: 'linked-entities', templateVersion: '1', estimate: { quality: 'lowerBound', value: 1000, scope: 'matches' }, threshold: 1000, continueLimit: 25, notices: [], warnings: [] } }),
};
const done: AskRun = { status: 'ok', result: askRunResultSchema.parse({ templateId: 'entity', result: { ref: { sourceId: 'demo', entityType: 'Item', stableId: 'a-1' }, display: { title: 'a', type: 'Item' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } } }) };

const parameters = { type: 'object', properties: { ref: { type: 'object', properties: { entityType: { type: 'string' }, stableId: { type: 'string' } }, required: ['entityType', 'stableId'], additionalProperties: false }, limit: { type: 'integer' } }, required: ['ref'], additionalProperties: false };
const operation = (name: string, templateId: 'linked-entities' | 'expand', resumable: boolean): GateOperation => ({
  descriptor: { name, version: VERSION, parameters },
  bound: { kind: 'page-limit', parameter: 'limit', max: 50, fallback: 25 },
  resumable,
  bind: (given) => ({ kind: 'run', input: { templateId, params: given } }),
  project: () => ({ elements: [] }),
});

interface Who {
  readonly principalId: string;
  readonly sourceId: string;
  readonly investigationId?: string;
  readonly mask: boolean;
}

const bindingOf = (name: string, version: string, given: Readonly<Record<string, unknown>>, who: Who): ContinueBinding => ({
  principalId: who.principalId,
  sourceId: who.sourceId,
  intent: name,
  definition: `${name}@${version}`,
  entities: Object.fromEntries(Object.entries(given).map(([key, value]) => [key, JSON.stringify(value)])),
  mask: who.mask,
  access: { policyVersion: 'none', sourceIdentity: 'source-identity' },
  ...(who.investigationId === undefined ? {} : { investigationId: who.investigationId }),
});

const ME: Who = { principalId: 'p-1', sourceId: 'demo', investigationId: 'inv-1', mask: false };

/** A reader built for one request: its actor, source, investigation and mask are the request's, and `verify` is the host's check of the token it carries. */
function requestReader(who: Who, now: number) {
  const runs: { input: AskRunInput; continuing: boolean }[] = [];
  const gate = {
    sourceReadable: () => Promise.resolve(),
    investigationReadable: () => Promise.resolve(),
    runner: () => ({
      run: (input: AskRunInput, options?: { continue?: boolean }) => {
        runs.push({ input, continuing: options?.continue === true });
        return Promise.resolve(options?.continue === true ? done : heavy);
      },
    }),
  };
  const reader = createGateReader({
    gate,
    binding: { sourceId: who.sourceId, ...(who.investigationId === undefined ? {} : { investigationId: who.investigationId }), mask: who.mask },
    operations: [operation('linked', 'linked-entities', true), operation('paged', 'expand', true), operation('plain', 'linked-entities', false)],
    continuation: { verify: (token, name, version, given) => verifyContinueToken(sign, token, bindingOf(name, version, given, who), now) },
  });
  return { reader, runs };
}

describe('a heavy run continued through a reader of the next request with the token of Ask', () => {
  const signal = new AbortController().signal;
  const asked = { operation: 'linked', parameters: { ref } };
  const effective = { ref, limit: 25 };
  const tokenFor = (who: Who, name = 'linked', version = VERSION) => issueContinueToken(sign, bindingOf(name, version, effective, who), NOW);

  it('stops as heavy on the first request, and continues once with continue on the next, whose reader verifies the token', async () => {
    const first = requestReader(ME, NOW + 1);
    expect(await first.reader.read(asked, signal)).toMatchObject({ status: 'partial', notRead: [{ code: 'heavy' }, { code: 'continue-limit' }] });
    const next = requestReader(ME, NOW + 2);
    expect(await next.reader.read({ ...asked, continuation: tokenFor(ME) }, signal)).toMatchObject({ status: 'ok' });
    expect(next.runs.map((run) => run.continuing)).toEqual([true]);
  });

  it.each([
    ['an expired token', ME, NOW + ASK_CONTINUE_LIFETIME_MS + 1, tokenFor(ME)],
    ['a tampered token', ME, NOW + 1, `${tokenFor(ME).slice(0, -1)}0`],
    ['another actor', { ...ME, principalId: 'p-2' }, NOW + 1, tokenFor(ME)],
    ['another source', { ...ME, sourceId: 'other' }, NOW + 1, tokenFor(ME)],
    ['another investigation', { ...ME, investigationId: 'inv-2' }, NOW + 1, tokenFor(ME)],
    ['the other mask', { ...ME, mask: true }, NOW + 1, tokenFor(ME)],
    ['another version of the operation', ME, NOW + 1, tokenFor(ME, 'linked', '2.0.0')],
    ['another operation', ME, NOW + 1, tokenFor(ME, 'other')],
  ])('refuses a token presented by %s, and the gate is never called', async (_name, who, now, given) => {
    const { reader, runs } = requestReader(who, now);
    expect(await reader.read({ ...asked, continuation: given }, signal)).toEqual({ status: 'refused', code: 'continuation-refused' });
    expect(runs).toEqual([]);
  });

  it('refuses a token the host verifies for an operation that cannot resume, with no call', async () => {
    for (const name of ['plain', 'paged']) {
      const { reader, runs } = requestReader(ME, NOW + 1);
      expect(await reader.read({ operation: name, parameters: { ref }, continuation: tokenFor(ME, name) }, signal)).toEqual({ status: 'refused', code: 'continuation-refused' });
      expect(runs).toEqual([]);
    }
  });
});
