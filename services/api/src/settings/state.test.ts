import type { AiStatusResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { readAiEnablement, type AiEnablement } from '../profile/ai-enablement.js';
import { settingState, settingStates } from './state.js';

const all: AiEnablement = { providerConfigured: true, ask: true, summary: true, assistant: true };
const ready: AiStatusResponse = { ask: { available: true }, summary: { available: true }, assistant: { available: true, messageWords: 1000, model: 'synthetic-model' } };
const state = (over: { enablement?: AiEnablement; configured?: AiStatusResponse; saved?: boolean }) =>
  settingState('features.summary', { enablement: over.enablement ?? all, configured: over.configured ?? ready, saved: over.saved === undefined ? {} : { 'features.summary': { version: 3, value: over.saved } } });

describe('the state of a feature switch', () => {
  it('is on by default, changeable, at version 1', () => {
    expect(state({})).toEqual({ key: 'features.summary', on: true, available: true, reason: null, origin: 'default', changeable: true, version: 1, saved: null });
  });

  it('is off and changeable when the console turned it off', () => {
    expect(state({ saved: false })).toMatchObject({ on: false, available: false, reason: 'console', origin: 'console', changeable: true, version: 3, saved: false });
  });

  it('stays pinned off by the environment whatever is saved', () => {
    expect(state({ enablement: { ...all, summary: false }, saved: true })).toMatchObject({ on: false, available: false, reason: 'deployment', origin: 'deployment', changeable: false, saved: true });
  });

  it('cannot be used or changed with no provider, whatever the environment switches say', () => {
    expect(state({ enablement: { providerConfigured: false, ask: false, summary: false, assistant: false }, saved: true })).toMatchObject({ on: true, available: false, reason: 'no-provider', changeable: false });
  });

  it('says not configured before it says off in the console', () => {
    const configured: AiStatusResponse = { ...ready, summary: { available: false } };
    expect(state({ configured })).toMatchObject({ on: true, available: false, reason: 'not-configured', changeable: false });
    expect(state({ configured, saved: false })).toMatchObject({ on: false, reason: 'not-configured', changeable: false });
  });

  it('answers the three keys in order', () => {
    expect(settingStates({ enablement: all, configured: ready, saved: {} }).map(({ key }) => key)).toEqual(['features.ask', 'features.summary', 'features.assistant']);
  });
});

// the rules of docs/ai-preview.md: the three switches are read only with a provider key, an empty value is not given, and only `off` turns a feature off
describe('the switches with nothing saved, over every value of the variables that decide them', () => {
  const keys = [undefined, '', 'synthetic'];
  const values = [undefined, '', 'on', 'off', 'neither'];
  const flags = { ask: 'NEBURYX_ASK_ENABLED', summary: 'NEBURYX_SUMMARY_ENABLED', assistant: 'NEBURYX_ASSISTANT_ENABLED' } as const;
  const features = ['ask', 'summary', 'assistant'] as const;
  const rows = values.flatMap((ask) => values.flatMap((summary) => values.map((assistant) => ({ ask, summary, assistant }))));

  it.each(keys.flatMap((key) => keys.map((file) => [key, file] as const)))('gives what the variables alone give with the key %j and the key file %j', (key, file) => {
    const provider = key === 'synthetic' || file === 'synthetic';
    const actual = rows.map((row) => {
      const read = readAiEnablement({ NEBURYX_ASK_API_KEY: key, NEBURYX_ASK_API_KEY_FILE: file, [flags.ask]: row.ask, [flags.summary]: row.summary, [flags.assistant]: row.assistant });
      return { row, states: read.ok ? settingStates({ enablement: read.enablement, configured: ready, saved: {} }) : read.problems };
    });
    const expected = rows.map((row) => {
      const refused = provider ? features.filter((feature) => row[feature] === 'neither').map((feature) => `${flags[feature]} must be on or off`) : [];
      const states = features.map((feature) => {
        const off = provider && row[feature] === 'off';
        return { key: `features.${feature}`, on: !off, available: provider && !off, reason: off ? 'deployment' : provider ? null : 'no-provider', origin: off ? 'deployment' : 'default', changeable: provider && !off, version: 1, saved: null };
      });
      return { row, states: refused.length > 0 ? refused : states };
    });

    expect(actual).toEqual(expected);
  });
});
