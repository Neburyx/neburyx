import { describe, expect, it } from 'vitest';
import { AGENT_RUN_CAUSES, AGENT_RUN_STATES, AGENT_STEP_NOT_RUN_REASONS, AGENT_STEP_STATES, agentRunStatusResponseSchema } from '@neburyx/contracts';
import { statusOf } from './agent-test-kit.js';
import { agentCountText } from './count-text.js';
import {
  leadsHeadline,
  CAUSE_WORDS,
  endCountsLine,
  unfinishedPhasesLine,
  GENERIC_STEP_NAME,
  limitSentence,
  nothingSendableText,
  phaseCountText,
  planLine,
  STATE_CHIPS,
  STEP_REASON_WORDS,
  STEP_STATE_WORDS,
  stepNameOf,
  stepsRanLine,
  startSourceText,
} from './copy.js';
import { endActionsOf, type EndTab } from './end-view.js';
import type { LeadsOfRun } from './run-session.js';
import { stepDetailOf, stepMarkOf } from './steps-list.js';

const LIMITS = { reads: 40, timeMs: 300000, steps: 20, rows: 2000 };

describe('the words of the run view', () => {
  it('name the seven phases of the plan, give a key the table lacks the generic name, and never take a name from the prototype of an object', () => {
    expect(['read-selection', 'widen', 'run-patterns', 'find-cycles', 'rank-and-group', 'flow-summary', 'shared-identifiers'].map(stepNameOf)).toEqual([
      'Read the selection',
      'Widen to related elements',
      'Run the mapped patterns',
      'Find cycles',
      'Rank and group',
      'Summarize flows',
      'Find shared identifiers',
    ]);
    expect(GENERIC_STEP_NAME).toBe('An unnamed phase');
    expect(stepNameOf('a-later-phase')).toBe(GENERIC_STEP_NAME);
    expect(stepNameOf('constructor')).toBe(GENERIC_STEP_NAME);
    expect(stepNameOf('toString')).toBe(GENERIC_STEP_NAME);
    expect(stepNameOf('widen')).toBe('Widen to related elements');
  });

  it('have a headline for every cause, a chip for every state, and words for every step state and reason the contract names', () => {
    for (const cause of AGENT_RUN_CAUSES) expect(CAUSE_WORDS[cause](LIMITS).headline, cause).not.toBe('');
    for (const state of AGENT_RUN_STATES) expect(STATE_CHIPS[state], state).toBeTruthy();
    for (const state of AGENT_STEP_STATES) expect(STEP_STATE_WORDS[state], state).toBeTruthy();
    for (const reason of AGENT_STEP_NOT_RUN_REASONS) expect(STEP_REASON_WORDS[reason], reason).toMatch(/^Not run · /);
  });

  it('take a limit from the record, not from the client', () => {
    expect(CAUSE_WORDS.reads({ ...LIMITS, reads: 7 }).headline).toBe('Stopped at the read limit (7 reads)');
    expect(CAUSE_WORDS.time({ ...LIMITS, timeMs: 90000 }).headline).toBe('Stopped at the time limit (1:30)');
    expect(limitSentence(2, 'before-leads')).toBe('2 phases had finished. The plan stopped before it ranked leads, so there are none to show. What ran is in the Checked list.');
    expect(limitSentence(4, 'leads-shown')).toBe('4 phases had finished and the plan had reached its lead step. What was found so far is shown and marked partial.');
    expect(limitSentence(4, 'leads-not-read')).toBe('4 phases had finished and the plan ranked leads, but they could not be read just now. Try again to show them.');
  });

  it('write each count with its label, and no number for a count whose quality is not known', () => {
    expect(agentCountText({ value: 1200, quality: 'exact' })).toBe('1,200 · exact');
    expect(agentCountText({ value: 3, quality: 'estimated' })).toBe('~3 (estimated)');
    expect(agentCountText({ value: 40, quality: 'lowerBound' })).toBe('≥ 40 · lower bound');
    expect(agentCountText({ quality: 'unknown' })).toBe('not known');
  });

  it("count the phases that ended done or partial from the server's list, and say partial in words except on a cancelled or failed run", () => {
    const steps = [...statusOf().steps, { key: 'find-cycles', producesLeads: false, state: 'partial' }, { key: 'flow-summary', producesLeads: false, state: 'failed' }] as const;
    expect(stepsRanLine('1:12', 'finished', steps, true)).toBe('1:12 · 2 of 5 phases ran · partial');
    expect(stepsRanLine('0:31', 'cancelled', steps, true)).toBe('0:31 · 2 of 5 phases ran');
    expect(stepsRanLine('0:58', 'failed', steps, true)).toBe('0:58 · 2 of 5 phases ran');
    expect(stepsRanLine(undefined, 'finished', steps, true)).toBe('2 of 5 phases ran · partial');
    expect(endCountsLine([...steps, { key: 'x', producesLeads: false, state: 'stopped' }], true)).toBe('1 phase completed, 1 partial, 1 failed, 2 not run. See what was checked.');
    expect(endCountsLine(steps, false)).toBe('1 phase completed, 1 partial, 1 failed, 1 not run.');
    expect(planLine('3c9e1f', 7)).toBe('Plan 3c9e1f · 7 phases');
  });

  it('name the phases that did not finish, in the plan\'s order and with the reason a phase was not run', () => {
    const steps = [
      { key: 'read-selection', producesLeads: false, state: 'done' },
      { key: 'widen', producesLeads: false, state: 'partial' },
      { key: 'run-patterns', producesLeads: false, state: 'not run', reason: 'declined' },
      { key: 'find-cycles', producesLeads: false, state: 'failed' },
      { key: 'flow-summary', producesLeads: false, state: 'stopped' },
      { key: 'shared-identifiers', producesLeads: false, state: 'not run' },
    ] as const;
    expect(unfinishedPhasesLine(steps)).toBe('Partial: Widen to related elements. Not run: Run the mapped patterns (declined), Summarize flows, Find shared identifiers. Failed: Find cycles.');
    expect(unfinishedPhasesLine([{ key: 'a-new-key', producesLeads: false, state: 'not run', reason: 'over-allowance' }])).toBe('Not run: An unnamed phase (over limit).');
    expect(unfinishedPhasesLine([{ key: 'widen', producesLeads: false, state: 'done' }])).toBe('');
  });

  it('say phase for one completed phase and phases for none or more', () => {
    const done = (n: number) => Array.from({ length: n }, (_, index) => ({ key: `p${index}`, producesLeads: false, state: 'done' as const }));
    expect(endCountsLine(done(0), false)).toBe('0 phases completed, 0 partial, 0 not run.');
    expect(endCountsLine(done(1), false)).toBe('1 phase completed, 0 partial, 0 not run.');
    expect(endCountsLine(done(2), false)).toBe('2 phases completed, 0 partial, 0 not run.');
  });

  it('count a phase in its unit, the rows a read phase read and what an analysis phase found, with the label after the number', () => {
    expect(phaseCountText('read-selection', { value: 3, quality: 'exact' }, false)).toBe('3 rows read · exact');
    expect(phaseCountText('widen', { value: 4, quality: 'exact' }, true)).toBe('4 rows read so far · exact');
    expect(phaseCountText('widen', { value: 18, quality: 'lowerBound' }, false)).toBe('≥ 18 rows read · lower bound');
    expect(phaseCountText('run-patterns', { value: 40, quality: 'estimated' }, false)).toBe('~40 rows read · estimated');
    expect(phaseCountText('run-patterns', { quality: 'unknown' }, false)).toBe('Rows read not known');
    expect(phaseCountText('find-cycles', { value: 2, quality: 'exact' }, false)).toBe('2 found · exact');
    expect(phaseCountText('rank-and-group', { value: 4, quality: 'lowerBound' }, false)).toBe('≥ 4 found · lower bound');
    expect(phaseCountText('a-later-phase', { value: 6, quality: 'exact' }, false)).toBe('Count 6 · exact');
    expect(phaseCountText('shared-identifiers', { quality: 'unknown' }, false)).toBe('Found not known');
    expect(phaseCountText('a-later-phase', { quality: 'unknown' }, false)).toBe('Count not known');
  });

  it('say why Start is not offered when only rule-derived relationships are selected or loaded', () => {
    const note = 'A run cannot start from rule-derived relationships. Select an entity or a sourced relationship.';
    expect(nothingSendableText('selection', 1)).toEqual({ line: '1 selected relationship, rule-derived · exact', note });
    expect(nothingSendableText('selection', 2)).toEqual({ line: '2 selected relationships, both rule-derived · exact', note });
    expect(nothingSendableText('selection', 5)).toEqual({ line: '5 selected relationships, all rule-derived · exact', note });
    expect(nothingSendableText('loaded', 0)).toEqual({ line: 'Only rule-derived relationships are loaded.', note: 'There is nothing to start from. Load a view first.' });
  });

  it('say how many elements a run starts from, and that the rest are not used when there are more than it takes', () => {
    expect(startSourceText('selection', 1, 1).line).toBe('1 selected element · exact');
    expect(startSourceText('loaded', 25, 30)).toEqual({ line: 'The first 25 of 30 loaded elements · exact', note: 'The rest are not used. Select the ones you want to choose.' });
  });
});

describe('a step on the list', () => {
  it('is pending while the run goes and the server reports it not run with no reason, and not run once the run ended', () => {
    const step = { key: 'widen', producesLeads: false, state: 'not run' } as const;
    expect(stepMarkOf(step, true)).toBe('pending');
    expect(stepDetailOf(step, true, false)).toBeUndefined();
    expect(stepMarkOf(step, false)).toBe('not run');
    expect(stepDetailOf({ ...step, reason: 'over-allowance' }, true, false)).toBe('Not run · over limit');
  });

  it('reads a stopped phase as not run, and gives no count to a phase that was refused, failed or stopped', () => {
    const count = { value: 3, quality: 'exact' } as const;
    expect(stepMarkOf({ key: 'widen', producesLeads: false, state: 'stopped', count }, false)).toBe('not run');
    expect(stepDetailOf({ key: 'widen', producesLeads: false, state: 'stopped', count }, false, false)).toBe('Not run · stopped');
    expect(stepDetailOf({ key: 'widen', producesLeads: false, state: 'refused', count }, false, false)).toBe('Refused');
    expect(stepDetailOf({ key: 'widen', producesLeads: false, state: 'failed', count }, false, false)).toBe('Failed');
    expect(stepDetailOf({ key: 'widen', producesLeads: false, state: 'partial', count: { value: 9, quality: 'lowerBound' } }, false, false)).toBe('≥ 9 rows read · lower bound');
  });

  it('marks the figure of a phase still going as not current while contact is lost, and leaves a finished phase as it was', () => {
    expect(stepDetailOf({ key: 'widen', producesLeads: false, state: 'running', count: { value: 4, quality: 'exact' } }, true, true)).toBe('4 rows read so far · exact · not current');
    expect(stepDetailOf({ key: 'widen', producesLeads: false, state: 'done', count: { value: 3, quality: 'exact' } }, true, true)).toBe('3 rows read · exact');
  });
});

describe('the status the view reads', () => {
  it('carries no outcome codes, so the view has none to word', () => {
    const withOutcomes = statusOf({}, [{ key: 'widen', producesLeads: false, state: 'done', outcomes: [] } as never]);
    expect(agentRunStatusResponseSchema.safeParse(withOutcomes).success).toBe(false);
  });

  it('reads a phase that lists its calls that did not run, with their labels, and words the phase as before', () => {
    const step = { key: 'run-patterns', producesLeads: false, state: 'not run' as const, reason: 'declined' as const, notRun: [{ position: 2, reason: 'declined' as const, label: 'A pattern name' }] };
    expect(agentRunStatusResponseSchema.safeParse(statusOf({}, [step])).success).toBe(true);
    expect(stepDetailOf(step, false, false)).toBe('Not run · declined');
  });
});

describe('the buttons of an ended run', () => {
  const tabs = ['leads', 'checked-list', 'steps'] as const;
  const afterLeads = [
    { key: 'read-selection', producesLeads: false, state: 'done' },
    { key: 'rank-and-group', producesLeads: true, state: 'done' },
  ] as const;
  const of = (over: Parameters<typeof statusOf>[0], offered: readonly EndTab[] = tabs, leads?: LeadsOfRun, steps?: Parameters<typeof statusOf>[1]) =>
    endActionsOf(statusOf(over, steps), offered, leads).map(({ action, primary }) => `${action}${primary ? '*' : ''}`);

  it("follow the frames' order and primary button for every ending, with Run again on each", () => {
    expect(of({ state: 'finished' })).toEqual(['leads*', 'checked-list', 'run-again']);
    expect(of({ state: 'found-nothing' }, ['checked-list', 'steps'])).toEqual(['checked-list*', 'run-again']);
    expect(of({ state: 'cancelled', cause: 'cancelled-by-user' }, ['checked-list', 'steps'])).toEqual(['checked-list', 'run-again']);
    expect(of({ state: 'failed', cause: 'restart' }, ['checked-list', 'steps'])).toEqual(['run-again*', 'checked-list']);
    expect(of({ state: 'limit-reached', cause: 'time' }, ['checked-list', 'steps'])).toEqual(['checked-list', 'run-again*']);
    expect(of({ state: 'limit-reached', cause: 'time' }, tabs, { kind: 'shown', shown: 3, moreNotShown: false }, afterLeads)).toEqual(['leads', 'checked-list', 'run-again']);
    expect(of({ state: 'limit-reached', cause: 'time' }, ['checked-list', 'steps'], { kind: 'not-read' }, afterLeads)).toEqual(['try-again*', 'checked-list', 'run-again']);
  });

  it('offer Show leads and the Checked list only where their tab is, so no dead button is drawn', () => {
    expect(of({ state: 'finished' }, ['steps'])).toEqual(['run-again']);
  });
});

describe('the headline of a finished run', () => {
  it('counts the leads the result shows, exact, or as a lower bound when it says more were found', () => {
    expect(leadsHeadline(4, false)).toBe('4 leads, ranked · exact');
    expect(leadsHeadline(1, false)).toBe('1 lead, ranked · exact');
    expect(leadsHeadline(20, true)).toBe('≥ 20 leads, ranked · lower bound');
  });
});
