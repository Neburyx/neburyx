import { describe, expect, it } from 'vitest';
import type { AssistantExpect } from './assistant-questions.js';
import { scoreOutcome } from './assistant-score.js';
import type { RouteOutcome } from './hooks.js';

type Reply = Extract<RouteOutcome, { status: 'routed' }>['reply'];

const KEYS = { c1: 'n-1', c2: 'n-2', c3: 'n-3' };
const routed = (reply: Reply, keys: Readonly<Record<string, string>> = KEYS): RouteOutcome => ({ status: 'routed', reply, calls: 1, keys });
const causeOf = (expected: AssistantExpect, outcome: RouteOutcome | undefined): string | undefined => {
  const score = scoreOutcome('set/u', expected, outcome);
  return score.verdict === 'miss' ? score.cause : undefined;
};

const ASK: AssistantExpect = { route: 'ask', intent: 'byId', entities: { id: 'n-1' } };
const CLARIFY: AssistantExpect = {
  route: 'clarify',
  intent: 'pair',
  role: 'second',
  entities: { first: 'n-1' },
  candidates: [
    { entityType: 'thing', stableId: 'n-2' },
    { entityType: 'thing', stableId: 'n-3' },
  ],
};

describe('the verdict on what the router did', () => {
  it('is right for each route that names what it should', () => {
    expect(causeOf({ route: 'view', view: [{ entityType: 'thing', stableId: 'n-1' }] }, routed({ route: 'view' }))).toBeUndefined();
    expect(causeOf({ route: 'view', view: [{ entityType: 'thing', stableId: 'n-1' }], form: 'table', types: ['Account'] }, routed({ route: 'view', form: 'table', types: ['account'] }))).toBeUndefined();
    expect(causeOf({ route: 'meaning', types: ['Account', 'Person'] }, routed({ route: 'meaning', types: ['person', ' account '] }))).toBeUndefined();
    expect(causeOf({ route: 'refuse', cause: 'raw-query' }, routed({ route: 'refuse', cause: 'raw-query' }))).toBeUndefined();
    expect(causeOf(ASK, routed({ route: 'ask', intent: 'byId', entities: {}, elements: { id: 'c1' } }))).toBeUndefined();
    expect(causeOf(ASK, routed({ route: 'ask', intent: 'byId', entities: { id: 'n-1' } }))).toBeUndefined();
  });

  it.each([
    ['no outcome at all', ASK, undefined, 'no-reply'],
    ['a router that ended without a route', ASK, { status: 'unplaced', calls: 2, keys: KEYS } as RouteOutcome, 'unplaced'],
    ['an expected refusal met by a router that ended without a route', { route: 'refuse', cause: 'unplaced' } as AssistantExpect, { status: 'unplaced', calls: 2, keys: KEYS } as RouteOutcome, 'unplaced'],
    ['a failed call', ASK, { status: 'failed', code: 'timeout', keys: KEYS } as RouteOutcome, 'failed'],
    ['a request that was too large', ASK, { status: 'too-large', keys: KEYS } as RouteOutcome, 'failed'],
    ['another route', ASK, routed({ route: 'view' }), 'wrong-route'],
    ['a refusal where a route was expected', ASK, routed({ route: 'refuse', cause: 'raw-query' }), 'wrong-route'],
    ['a route where a refusal was expected', { route: 'refuse', cause: 'raw-query' } as AssistantExpect, routed({ route: 'view' }), 'wrong-route'],
    ['another cause of refusal', { route: 'refuse', cause: 'raw-query' } as AssistantExpect, routed({ route: 'refuse', cause: 'other-source' }), 'wrong-cause'],
    ['another type name', { route: 'meaning', types: ['Account'] } as AssistantExpect, routed({ route: 'meaning', types: ['Person'] }), 'wrong-types'],
    ['a view with types where none were asked', { route: 'view', view: [{ entityType: 'thing', stableId: 'n-1' }] } as AssistantExpect, routed({ route: 'view', types: ['Account'] }), 'wrong-types'],
    ['a table where sentences were asked', { route: 'view', view: [{ entityType: 'thing', stableId: 'n-1' }] } as AssistantExpect, routed({ route: 'view', form: 'table' }), 'wrong-form'],
    ['another intent', ASK, routed({ route: 'ask', intent: 'pair', entities: { id: 'n-1' } }), 'wrong-intent'],
    ['another value', ASK, routed({ route: 'ask', intent: 'byId', entities: { id: 'n-2' } }), 'wrong-entities'],
    ['an element named by a key the turn does not hold', ASK, routed({ route: 'ask', intent: 'byId', entities: {}, elements: { id: 'c9' } }), 'wrong-entities'],
    ['a clarification of another role', CLARIFY, routed({ route: 'clarify', intent: 'pair', role: 'first', entities: { first: 'n-1' }, candidates: ['c2', 'c3'] }), 'wrong-entities'],
    ['a clarification with another candidate', CLARIFY, routed({ route: 'clarify', intent: 'pair', role: 'second', entities: { first: 'n-1' }, candidates: ['c2', 'c1'] }), 'wrong-candidates'],
    ['a clarification with a candidate the turn does not hold', CLARIFY, routed({ route: 'clarify', intent: 'pair', role: 'second', entities: { first: 'n-1' }, candidates: ['c2', 'c9'] }), 'wrong-candidates'],
    ['a clarification with one candidate too many', CLARIFY, routed({ route: 'clarify', intent: 'pair', role: 'second', entities: { first: 'n-1' }, candidates: ['c2', 'c3', 'c1'] }), 'wrong-candidates'],
  ])('is a miss for %s, with its cause', (_name, expected, outcome, cause) => {
    expect(causeOf(expected, outcome)).toBe(cause);
  });

  it('reads candidates by stable id, in any order, and types in any order and case, but a candidate id only in the case it is written', () => {
    expect(causeOf(CLARIFY, routed({ route: 'clarify', intent: 'pair', role: 'second', entities: { first: 'n-1' }, candidates: ['c3', 'c2'] }))).toBeUndefined();
    expect(causeOf(CLARIFY, routed({ route: 'clarify', intent: 'pair', role: 'second', entities: { first: 'n-1' }, candidates: ['c2', 'c3'] }, { c1: 'n-1', c2: 'n-2', c3: 'N-3' }))).toBe('wrong-candidates');
    expect(causeOf({ route: 'meaning', types: ['A', 'b'] }, routed({ route: 'meaning', types: ['B', 'a'] }))).toBeUndefined();
  });
});
