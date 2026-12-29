import { communityDecision, patternListResponseSchema, type PolicyDecision } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { declaredTypesIn } from '../identity/source-decision.js';
import type { Principal, PolicyProvider } from '../seams/seams.js';
import { memoryStoreWith } from '../testing/app-store.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { codeOf, jsonHeaders, OTHER_IDENTITY, patternApp, SAVED_PATTERN_MAPPING, TEST_KEYS, type PatternApp } from '../testing/saved-pattern-rig.js';

const step = (relationshipType: string, arrivesAt: string) => ({ relationshipTypes: [relationshipType], direction: 'out' as const, arrivesAt });
const PLAIN = { anchorType: 'maker', steps: [step('LINKS', 'maker')] };
/** A condition on a property the mapping marks as personal data. */
const PERSONAL = { anchorType: 'maker', steps: [{ ...step('LINKS', 'maker'), conditions: [{ on: 'neighbor' as const, property: 'phoneNum', op: 'eq' as const, value: { kind: 'text' as const, value: 'typed-one' } }] }] };

async function store(context: PatternApp, name: string, definition: Readonly<Record<string, unknown>>, principal: Principal, shared = false): Promise<string> {
  const written = { principal, traceId: 't', audit: context.audit.sink };
  const saved = await context.store.savePattern({ sourceId: 'demo', name, kind: 'definition', presetId: null, templateId: null, templateVersion: null, params: null, definition, anchor: null }, written);
  if (saved.outcome !== 'saved') throw new Error(`not saved: ${saved.outcome}`);
  if (shared) await context.store.changePattern({ id: saved.row.id, ownerId: principal.id, expectedVersion: saved.row.version, visibility: 'shared' }, written);
  return saved.row.id;
}

describe('a list whose left-out patterns are more than the store reads at once', () => {
  const page = async (context: PatternApp, cursor?: string) =>
    patternListResponseSchema.parse((await context.app.inject({ url: `/v1/patterns?sourceId=demo&limit=2${cursor === undefined ? '' : `&cursor=${encodeURIComponent(cursor)}`}` })).json());

  it('fills the page from behind them, and mints a cursor only where a shown pattern remains', async () => {
    const context = await patternApp();
    const me = await context.store.localPrincipal();
    await store(context, 'oldest', PLAIN, me);
    await store(context, 'older', PLAIN, me);
    for (let index = 0; index < 101; index += 1) await store(context, `theirs-${String(index)}`, PERSONAL, OTHER_IDENTITY.principal, true);
    await store(context, 'newest', PLAIN, me);

    const first = await page(context);
    expect(first.items.map((item) => item.name)).toEqual(['newest', 'older']);
    const second = await page(context, first.nextCursor ?? undefined);
    expect([second.items.map((item) => item.name), second.nextCursor]).toEqual([['oldest'], null]);
    await context.app.close();
  });
});

/** A policy whose first decision on the source hides `first`, and every later one `later`. */
function changingAfterOne(first: readonly string[], later: readonly string[]): { readonly policy: PolicyProvider; readonly decisions: () => number } {
  let asked = 0;
  return {
    decisions: () => asked,
    policy: {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => Promise.resolve(communityDecision()),
      decideSource: () => {
        asked += 1;
        const decision: PolicyDecision = { ...communityDecision(), restrictedEntityTypes: [...(asked === 1 ? first : later)], restrictedRelationshipTypes: [] };
        return Promise.resolve(decision);
      },
    },
  };
}

const USES = { anchorType: 'maker', steps: [step('USES_TOOL', 'tool')] };

/** A pattern its owner saved while nothing was hidden, then the application that reads it under the policy. */
async function savedThenUnder(policy: PolicyProvider) {
  const sharing = memoryStoreWith({});
  const before = await patternApp({ sharing });
  const id = await store(before, 'Tools', USES, LOCAL_PRINCIPAL);
  await before.app.close();
  // a restriction is followed only where the types it names are known to be declared
  return { id, ...(await patternApp({ sharing, policy, declaredTypesOf: declaredTypesIn(SAVED_PATTERN_MAPPING, TEST_KEYS.ruleVersion) })) };
}

type Context = Awaited<ReturnType<typeof savedThenUnder>>;

const list = ({ app }: Context) => app.inject({ url: '/v1/patterns?sourceId=demo' });
const rename = ({ app, id }: Context) => app.inject({ method: 'PUT', url: `/v1/patterns/${id}`, headers: jsonHeaders, payload: JSON.stringify({ expectedVersion: 1, name: 'Renamed' }) });

describe('a list and a change under a policy that hides a type differently when asked again', () => {
  it('lists what the first decision withholds as withheld, naming no hidden type, and asks once', async () => {
    const changing = changingAfterOne(['tool'], []);
    const context = await savedThenUnder(changing.policy);
    const answer = await list(context);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.json<{ items: unknown[] }>().items).toHaveLength(1);
    for (const hidden of ['"tool"', 'USES_TOOL']) expect(answer.body).not.toContain(hidden);
    expect(changing.decisions()).toBe(1);
    await context.app.close();
  });

  it('changes nothing of what the first decision withholds, and asks once', async () => {
    const changing = changingAfterOne(['tool'], []);
    const context = await savedThenUnder(changing.policy);
    const before = await context.store.readPattern(context.id, LOCAL_PRINCIPAL.id);
    const answer = await rename(context);
    expect([answer.statusCode, codeOf(answer)], answer.body).toEqual([404, 'NOT_FOUND']);
    expect(await context.store.readPattern(context.id, LOCAL_PRINCIPAL.id)).toEqual(before);
    expect(changing.decisions()).toBe(1);
    await context.app.close();
  });

  it.each([['listed', list], ['renamed', rename]] as const)('is %s whole where only a later decision hides the type', async (_name, ask) => {
    const changing = changingAfterOne([], ['tool']);
    const context = await savedThenUnder(changing.policy);
    const answer = await ask(context);
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.body).toContain('USES_TOOL');
    await context.app.close();
  });
});
