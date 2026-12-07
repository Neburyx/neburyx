import { AGENT_ENABLED_VARIABLE, type AiStatusResponse } from '@neburyx/contracts';
import type { AgentRunDeps } from '@neburyx/ee-ask';
import { afterAll, describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { appOf, boot, NO_PROVIDER, noSource, removeAgentBootFolders, statusOf, withSource, type Booted } from '../testing/agent-boot.js';

afterAll(removeAgentBootFolders);

const routesOf = (booted: Booted) => registeredRoutesOf(appOf(booted)).map((entry) => `${entry.method} ${entry.url}`).sort();
const warnings = (booted: Booted) => booted.lines.filter((line) => (line.level ?? 0) >= 40).map((line) => [line.level, line.event]);
const withoutAgent = ({ agent: _agent, ...rest }: AiStatusResponse) => rest;

describe('the agent switched off is today\'s main', () => {
  it.each([
    ['a source', withSource],
    ['no source', noSource],
  ])('with %s and no provider: the extension is never loaded, no store is opened, and the routes and status are those of a build without the extension but for the agent\'s reason', async (_name, config) => {
    const off = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: config, [AGENT_ENABLED_VARIABLE]: 'off' });
    const without = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: config }, { build: 'without-extension' });
    expect([off.errors.join(''), without.errors.join('')]).toEqual(['', '']);
    expect([off.loads(), off.contexts, off.opened, off.composed]).toEqual([0, [], [], []]);
    expect(routesOf(off)).toEqual(routesOf(without));
    const [offStatus, withoutStatus] = [await statusOf(off), await statusOf(without)];
    expect(withoutAgent(offStatus)).toEqual(withoutAgent(withoutStatus));
    expect([offStatus.agent, withoutStatus.agent]).toEqual([{ available: false, reason: 'switched off' }, { available: false, reason: 'not in this build' }]);
    expect(warnings(off)).toEqual(warnings(without));
    await appOf(off).close();
    await appOf(without).close();
    expect(off.order).toEqual(without.order);
  });
});

describe('the default value with no AI setting', () => {
  it('starts with no source: the provider features unavailable and the agent unavailable with its reason', async () => {
    const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: noSource });
    expect(booted.errors.join('')).toBe('');
    expect(booted.result.exitCode).toBe(0);
    expect(await statusOf(booted)).toEqual({ ask: { available: false }, summary: { available: false }, assistant: { available: false }, agent: { available: false, reason: 'not configured' } });
    await appOf(booted).close();
  });

  it('starts with a source: the provider features unavailable, the agent available, composed over the host\'s dispatch and the one durable writer of the audit store', async () => {
    const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource });
    expect(booted.errors.join('')).toBe('');
    expect(booted.loads()).toBe(1);
    expect(await statusOf(booted)).toEqual({ ask: { available: false }, summary: { available: false }, assistant: { available: false }, agent: { available: true } });
    expect(booted.composed).toHaveLength(1);
    const deps = booted.composed[0] as AgentRunDeps;
    // the reads of a run go through the host's dispatch over the gate; the full run of each pack proves it on the real gate (agent-run.test.ts)
    expect(typeof deps.createDispatch).toBe('function');
    await deps.durable()?.record({ actorId: 'u', actorRole: 'investigator', action: 'agent.run.started', result: 'success', traceId: 'parity-probe' });
    expect(booted.audits.map((event) => event.traceId)).toEqual(['parity-probe']);
    await appOf(booted).close();
  });
});

describe('the AI read-slot share with the agent alone', () => {
  it('stops the start on a share that is not accepted, naming the variable and its range and never the value, as with a provider', async () => {
    for (const env of [{ ...NO_PROVIDER, NEBURYX_CONFIG: withSource }, { ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'on' }]) {
      const booted = await boot({ ...env, NEBURYX_AI_MAX_SLOT_SHARE: '7.5' });
      expect(booted.result.exitCode).toBe(1);
      expect(booted.errors.join('')).toBe('invalid configuration: NEBURYX_AI_MAX_SLOT_SHARE must be a number above 0 and up to 1\n');
      expect(booted.errors.join('')).not.toContain('7.5');
    }
  });

  it('starts with a share that is accepted, the agent available', async () => {
    const booted = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, NEBURYX_AI_MAX_SLOT_SHARE: '0.3' });
    expect(booted.errors.join('')).toBe('');
    expect((await statusOf(booted)).agent).toEqual({ available: true });
    await appOf(booted).close();
  });

  it('is not read with the agent switched off and no provider: the start goes on as in a build without the extension', async () => {
    const off = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, [AGENT_ENABLED_VARIABLE]: 'off', NEBURYX_AI_MAX_SLOT_SHARE: '7.5' });
    const without = await boot({ ...NO_PROVIDER, NEBURYX_CONFIG: withSource, NEBURYX_AI_MAX_SLOT_SHARE: '7.5' }, { build: 'without-extension' });
    expect([off.errors.join(''), without.errors.join(''), off.loads()]).toEqual(['', '', 0]);
    await appOf(off).close();
    await appOf(without).close();
  });
});
