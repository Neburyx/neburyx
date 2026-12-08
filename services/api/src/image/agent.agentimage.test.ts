import { parse } from 'yaml';
import { z } from 'zod';
import { beforeAll, describe, expect, it } from 'vitest';
import { dockerOk } from './docker.js';

const CONTAINER = process.env['NEBURYX_AGENT_IMAGE_CONTAINER'] ?? '';
const FORBIDDEN_NAMES = ['NEBURYX_ASK_API_KEY', 'NEBURYX_ASK_API_KEY_FILE', 'NEBURYX_PROFILE', 'NEBURYX_AGENT_ENABLED', 'NEBURYX_LOOKUP_CONFIG'];
const MODEL_OR_LOOKUP = /MODEL|PROVIDER|LOOKUP|API_KEY|ANTHROPIC|OPENAI/u;

const unavailable = z.object({ available: z.literal(false) }).strict();
const aiStatus = z.object({
  agent: z.object({ available: z.literal(true) }),
  assistant: unavailable,
  ask: unavailable,
  summary: unavailable,
});
const mappingAi = z
  .object({
    ai: z.object({ preview: z.unknown().optional() }).passthrough().optional(),
  })
  .passthrough();

let url = '';
let envNames: readonly string[] = [];

beforeAll(async () => {
  if (CONTAINER === '') throw new Error('NEBURYX_AGENT_IMAGE_CONTAINER names no container: start the built image first, then run this check against it');
  const port = await dockerOk(['port', CONTAINER, '8080/tcp']);
  url = `http://127.0.0.1:${port.split('\n')[0]?.split(':').pop()}`;
  const names = await dockerOk(['inspect', CONTAINER, '--format', '{{range .Config.Env}}{{println .}}{{end}}']);
  envNames = names
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.split('=')[0] ?? '');
});

describe('the built image in agent mode, with no provider and no switch', () => {
  it('sets no provider key, no profile, no agent switch, no lookup setting and no model setting', () => {
    expect(envNames.length).toBeGreaterThan(0);
    expect(envNames.filter((name) => FORBIDDEN_NAMES.includes(name))).toEqual([]);
    expect(envNames.filter((name) => MODEL_OR_LOOKUP.test(name))).toEqual([]);
  });

  it('mounts a mapping file with no ai.preview key', async () => {
    const path = envNames.includes('NEBURYX_CONFIG') ? await dockerOk(['exec', CONTAINER, 'printenv', 'NEBURYX_CONFIG']) : '';
    expect(path).not.toBe('');
    const mapping = mappingAi.parse(parse(await dockerOk(['exec', CONTAINER, 'cat', path])));
    expect(mapping.ai === undefined || !('preview' in mapping.ai)).toBe(true);
  });

  it('answers its readiness route', async () => {
    expect((await fetch(`${url}/health/ready`)).status).toBe(200);
  });

  it('reports agent mode available and every model-backed feature off', async () => {
    const response = await fetch(`${url}/v1/ai/status`);
    expect(response.status).toBe(200);
    expect(aiStatus.safeParse(await response.json()).success).toBe(true);
  });

  it('reports no lookup destination', async () => {
    const response = await fetch(`${url}/v1/lookup/destinations`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      configured: false,
      destinations: [],
    });
  });

  it('has no sign-in at this build, so no request is without a session', async () => {
    const me = z.object({ identityMode: z.string() }).parse(await (await fetch(`${url}/v1/me`)).json());
    expect(me.identityMode).toBe('none');
  });
});
