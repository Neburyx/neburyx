import { AGENT_ENABLED_VARIABLE } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { appOf, boot, NO_PROVIDER, PROVIDER, removeAgentBootFolders, withSource } from '../testing/agent-boot.js';
import { makeAskFolder } from '../testing/ask-folder.js';

afterAll(removeAgentBootFolders);

/** The paths that belong to an AI feature, whoever registers them. */
const AI_PATH = /^\/v1\/(ai|ask|summary|assistant|agent)(\/|$)|\/(screenings|checked-list|checked-lists|draft\/ai-notes)(\/|$)/;
/** Says only what the deployment offers: no feature runs and nothing stored is read. */
const NOT_A_FEATURE_ROUTE = '/v1/ai/status';

const providerOn = () => ({ ...PROVIDER, NEBURYX_CONFIG: withSource, NEBURYX_ASK_MAPPING_FOLDER: makeAskFolder(['demo']) });

describe.each([
  ['every AI feature on', () => providerOn(), {}],
  ['the agent off', () => ({ ...providerOn(), [AGENT_ENABLED_VARIABLE]: 'off' }), {}],
  ['the AI code loaded for the agent alone', () => ({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource }), {}],
  ['no AI code', () => ({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource }), { build: 'without-extension' as const }],
])('the routes of AI features with %s', (_label, env, options) => {
  it('every one declares the capability ai, the ones the extension mounts included', async () => {
    const booted = await boot(env(), options);
    const app = appOf(booted);
    const registered = registeredRoutesOf(app);
    const mounted = 'build' in options ? [] : booted.extension.routeGroups.flatMap((group) => group.routes.map((route) => `${route.method} ${route.url}`));
    const features = registered.filter((route) => route.url !== NOT_A_FEATURE_ROUTE && (AI_PATH.test(route.url) || mounted.includes(`${route.method} ${route.url}`)));
    expect(features.length).toBeGreaterThan(0);
    expect(registered.filter((route) => route.url === NOT_A_FEATURE_ROUTE).map((route) => route.capability)).not.toContainEqual(expect.anything());
    expect(registered.some((route) => route.url === NOT_A_FEATURE_ROUTE)).toBe(true);
    expect(features.filter((route) => route.capability?.needs !== 'ai').map((route) => `${route.method} ${route.url}`)).toEqual([]);
    expect(mounted.filter((route) => !features.some((entry) => `${entry.method} ${entry.url}` === route))).toEqual([]);
    await app.close();
  });
});
