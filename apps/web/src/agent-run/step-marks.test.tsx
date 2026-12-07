import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRunStatusResponse } from '@neburyx/contracts';
import { StepsList, type StepMark } from './steps-list.js';

afterEach(cleanup);

type Step = AgentRunStatusResponse['steps'][number];

const CSS = readFileSync(join(import.meta.dirname, '../styles/agent-run.css'), 'utf8');

/** The declarations of one rule, by its exact selector line. */
function rule(selector: string): string {
  const start = CSS.indexOf(`\n${selector} {`);
  if (start < 0) return '';
  return CSS.slice(start, CSS.indexOf('}', start));
}

const STEPS: ReadonlyArray<readonly [Step, StepMark]> = [
  [{ key: 'read-selection', producesLeads: false, state: 'done', count: { value: 3, quality: 'exact' } }, 'done'],
  [{ key: 'widen', producesLeads: false, state: 'running' }, 'running'],
  [{ key: 'run-patterns', producesLeads: false, state: 'waiting' }, 'waiting'],
  [{ key: 'find-cycles', producesLeads: false, state: 'partial' }, 'partial'],
  [{ key: 'rank-and-group', producesLeads: true, state: 'not run' }, 'pending'],
  [{ key: 'flow-summary', producesLeads: false, state: 'not run', reason: 'declined' }, 'not run'],
  [{ key: 'shared-identifiers', producesLeads: false, state: 'stopped' }, 'not run'],
  [{ key: 'widen', producesLeads: false, state: 'refused' }, 'refused'],
  [{ key: 'widen', producesLeads: false, state: 'failed' }, 'failed'],
];

describe('the mark of each phase', () => {
  it('draws one mark per phase, of its state', () => {
    const { container } = render(<StepsList steps={STEPS.map(([step]) => step)} going />);
    const marks = [...container.querySelectorAll('li.agent-step')].map((item) => [...item.classList].find((name) => name.startsWith('agent-step-'))?.replace('agent-step-', '').replace('-', ' '));
    expect(marks).toEqual(STEPS.map(([, mark]) => mark));
    for (const item of container.querySelectorAll('li.agent-step')) expect(item.querySelectorAll('.agent-step-mark')).toHaveLength(1);
  });

  it('marks a waiting phase with the caution pause mark, which does not turn, and a running phase with the turning accent ring', () => {
    expect(rule('.agent-step-waiting .agent-step-mark')).toContain('border-color: var(--color-caution-text)');
    expect(rule('.agent-step-waiting .agent-step-mark')).toContain('background: var(--color-caution-surface)');
    expect(rule('.agent-step-waiting .agent-step-mark::after')).toContain('border-width: 0 var(--space-2)');
    expect(CSS).not.toMatch(/\.agent-step-waiting \.agent-step-mark[^{]*\{[^}]*animation/);
    expect(rule('.agent-step-running .agent-step-mark')).toContain('border-top-color: var(--color-accent)');
    expect(CSS).toMatch(/\.agent-step-running \.agent-step-mark \{[^}]*animation: agent-turn/);
  });

  it('gives the waiting chip the caution colours and the running chip the accent ones', () => {
    expect(rule('.agent-chip-waiting')).toContain('background: var(--color-caution-surface)');
    expect(rule('.agent-chip-waiting')).toContain('color: var(--color-caution-text)');
    expect(rule('.agent-chip-running')).toContain('background: var(--color-accent-surface)');
  });
});
