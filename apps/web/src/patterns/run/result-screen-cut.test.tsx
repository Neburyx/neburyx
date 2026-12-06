import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PatternRunResponse } from '@neburyx/contracts';
import type { ApiResult } from '../../api/client.js';
import { definitionOk, settle } from '../patterns-kit.js';
import { cleanup, inRun, ran, runWorkspace } from './run-kit.js';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(new Date('2026-11-13T09:46:30.000Z'));
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const ok = (value: PatternRunResponse): ApiResult<PatternRunResponse> => ({ ok: true, value });
const withCut = (answer: PatternRunResponse, id: string, masked: boolean): PatternRunResponse => {
  if (answer.status !== 'ok') throw new Error('ok');
  const properties = [{ key: 'note', value: 'Dear claims', dataClass: 'text' as const, masked, truncated: { limit: 1024 } }];
  return { ...answer, nodes: answer.nodes.map((node) => (node.ref.stableId === id ? { ...node, properties } : node)) };
};

describe('the summary line of a result whose match holds a cut value', () => {
  it('adds "1 match has a cut value." next to the count, and nothing for a masked one', async () => {
    await runWorkspace({ runDefinition: async () => ok(withCut(definitionOk(['acc-2', 'acc-3']), 'acc-2', false)) });
    await ran();
    await settle();
    expect(inRun().getByText(/1 match has a cut value\./)).toBeTruthy();
    cleanup();
    await runWorkspace({ runDefinition: async () => ok(withCut(definitionOk(['acc-2', 'acc-3']), 'acc-2', true)) });
    await ran();
    await settle();
    expect(inRun().queryByText(/has a cut value/)).toBeNull();
  });
});

describe('the label of a cut detail in a match', () => {
  it('stands as its own block under the value', async () => {
    await runWorkspace({ runDefinition: async () => ok(withCut(definitionOk(['acc-2', 'acc-3']), 'acc-2', false)) });
    await ran();
    await settle();
    const chip = inRun().getByText('Cut at 1,024 bytes');
    expect(chip.classList.contains('run-detail-cut')).toBe(true);
    expect(chip.closest('li')?.textContent).toContain('note is “Dear claims');
  });
});
