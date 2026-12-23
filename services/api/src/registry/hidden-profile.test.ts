import { describe, expect, it } from 'vitest';
import { communitySeams } from '../seams/community-seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import type { Json } from '../testing/mapping.js';
import { startSearchApp, type SearchAppOptions } from '../testing/search-app.js';

const definition = (id: string, name: string, relationship: string, arrivesAt: string): Json => ({ id, name, definition: { anchorType: 'person', steps: [{ relationshipTypes: [relationship], direction: 'out', arrivesAt }] } });
const patterns: Json[] = [
  { id: 'own-item', name: 'Own item', template: 'linked-entities', bind: { anchor: 'person', target: 'person', via: 'OWNS' } },
  { id: 'own-vault', name: 'Own vault', template: 'shared-attribute', bind: { anchor: 'person', attribute: 'vault', via: 'OPENS' } },
  definition('reaches-item', 'Reaches an item', 'OWNS', 'item'),
  definition('reaches-vault', 'Reaches a vault', 'OPENS', 'vault'),
];
const mapping = hiddenMapping({ patterns });
const ME = LOCAL_IDENTITY.principal.id;
const VAULT: Hidden = { entityTypes: ['vault'] };
const NAMES_A_VAULT = /vault|KEPT_IN|OPENS/i;

async function rig(options: SearchAppOptions & { readonly hidden?: Hidden } = {}) {
  const hidden: Record<string, Hidden> = options.hidden === undefined ? {} : { [ME]: options.hidden };
  const { app } = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy(hidden), ...options });
  const profile = (tag?: string) => app.inject({ url: '/v1/sources/demo/profile', headers: tag === undefined ? {} : { 'if-none-match': tag } });
  const templates = () => app.inject({ url: '/v1/templates?sourceId=demo' });
  const restrict = (to: Hidden | undefined) => {
    if (to === undefined) delete hidden[ME];
    else hidden[ME] = to;
  };
  return { app, profile, templates, restrict };
}

const tagOf = (response: { headers: Record<string, unknown> }): string => String(response.headers['etag']);

describe('the source profile of a person with a hidden type', () => {
  it('names no hidden type, row, rule, preset, style rule or excerpt line, and keeps the rest', async () => {
    const response = await (await rig({ hidden: VAULT })).profile();
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toMatch(NAMES_A_VAULT);
    const body = response.json();
    expect(body.entityTypes.map((entity: { type: string }) => entity.type)).toEqual(['person', 'member', 'item']);
    expect(body.relationshipTypes.map((row: { type: string }) => row.type)).toEqual(['KNOWS', 'OWNS']);
    expect(body.derivedRules.map((rule: { id: string }) => rule.id)).toEqual(['through-item']);
    expect(body.presets.map((preset: { id: string }) => preset.id)).toEqual(['own-item']);
    expect(body.styleRules).toEqual([]);
    expect(body.mappingExcerpt).toContain('through-item');
  });

  it('leaves out a hidden relationship type and keeps the entity types it joins', async () => {
    const response = await (await rig({ hidden: { relationshipTypes: ['OPENS'] } })).profile();
    expect(response.body).not.toMatch(/OPENS|own-vault|through-vault/);
    expect(response.json().entityTypes.map((entity: { type: string }) => entity.type)).toContain('vault');
  });

  it('is the whole profile, tagged by the configuration, when nothing is hidden', async () => {
    const response = await (await rig()).profile();
    expect(response.body).toMatch(/KEPT_IN/);
    expect(tagOf(response)).toBe(`"${mapping.sources[0]?.configHash ?? ''}"`);
  });

  it('answers 304 to its own tag and 200 to the tag of another view', async () => {
    const { profile, restrict } = await rig();
    const whole = tagOf(await profile());
    restrict(VAULT);
    const narrowed = await profile(whole);
    expect(narrowed.statusCode).toBe(200);
    expect(narrowed.body).not.toMatch(NAMES_A_VAULT);
    expect(tagOf(narrowed)).not.toBe(whole);
    expect((await profile(tagOf(narrowed))).statusCode).toBe(304);
    restrict({ entityTypes: ['item'] });
    const other = await profile(tagOf(narrowed));
    expect(other.statusCode).toBe(200);
    expect(tagOf(other)).not.toBe(tagOf(narrowed));
    restrict(undefined);
    expect((await profile(tagOf(narrowed))).statusCode).toBe(200);
  });

  it('keeps its bytes and its tag when only a hidden declaration changes', async () => {
    const changed = hiddenMapping({
      patterns,
      entities: [
        { type: 'person', label: 'Person', stable_id: 'id', search: ['id'] },
        { type: 'member', label: 'Person', stable_id: 'memberId' },
        { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] },
        { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id', 'code'] },
      ],
    });
    expect(changed.sources[0]?.configHash).not.toBe(mapping.sources[0]?.configHash);
    const [before, after] = [await (await rig({ hidden: VAULT })).profile(), await (await rig({ hidden: VAULT, mapping: changed })).profile()];
    expect(after.body).toBe(before.body);
    expect(tagOf(after)).toBe(tagOf(before));
  });
});

describe('the template list of a person with a hidden type', () => {
  it('lists the presets and built-in definitions of their view only', async () => {
    const listed = (await (await rig({ hidden: VAULT })).templates()).json();
    expect(listed.presets.map((preset: { id: string }) => preset.id)).toEqual(['own-item']);
    expect(listed.builtInDefinitions.map((item: { id: string }) => item.id)).toEqual(['reaches-item']);
    expect(JSON.stringify([listed.presets, listed.builtInDefinitions])).not.toMatch(NAMES_A_VAULT);
  });

  it('lists all of them when nothing is hidden', async () => {
    const listed = (await (await rig()).templates()).json();
    expect(listed.presets.map((preset: { id: string }) => preset.id)).toEqual(['own-item', 'own-vault']);
    expect(listed.builtInDefinitions.map((item: { id: string }) => item.id)).toEqual(['reaches-item', 'reaches-vault']);
  });
});

describe('a source that may not be described', () => {
  const failing = (decideSource: NonNullable<ReturnType<typeof restrictingPolicy>['decideSource']>) => ({ ...restrictingPolicy({}), decideSource });
  const refusals = [
    ['is refused', failing(() => Promise.resolve({ allowed: false, reason: 'no-grant' })), 404],
    ['has a policy that cannot answer', failing(() => Promise.resolve({ allowed: false, reason: 'policy-unavailable' })), 404],
    ['has a policy that throws', failing(() => Promise.reject(new Error('unreachable'))), 500],
    ['restricts a type the source does not declare', restrictingPolicy({ [ME]: { entityTypes: ['elsewhere'] } }), 404],
  ] as const;

  it.each(refusals)('gives no body and no 304 when the source %s', async (_name, policy, status) => {
    const held = tagOf(await (await rig()).profile());
    const { profile, templates } = await rig({ policy: { ...communitySeams().policy, ...policy } });
    for (const response of [await profile(held), await profile('*'), await templates()]) {
      expect(response.statusCode).toBe(status);
      expect(response.body).not.toMatch(NAMES_A_VAULT);
      expect(response.headers['etag']).toBeUndefined();
    }
  });
});
