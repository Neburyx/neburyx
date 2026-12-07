import { describe, expect, it } from 'vitest';
import { AGENT_CHECK_NOT_DONE_CODES, ASSISTANT_STEP_CODES, type AgentCheckedListItem } from '@neburyx/contracts';
import { CHECK_STATE_CHIPS, CHECKED_LIST_COPY, checkSentenceOf, failureSentence, NOT_RUN_WORDS, partialBanner, planIdOf, runIdOf } from './checked-list-copy.js';

const LIMITS = { reads: 40, timeMs: 300000, steps: 20, rows: 2000 };

describe('Checked list words', () => {
  it('names the limit that ended a partial run with the record’s figure, and without one where the panel holds none', () => {
    expect(partialBanner('time', LIMITS)).toBe('Partial: the run stopped at the time limit (5:00). What it checked is listed below.');
    expect(partialBanner('reads', LIMITS)).toBe('Partial: the run stopped at the read limit (40 reads). What it checked is listed below.');
    expect(partialBanner('rows', undefined)).toBe('Partial: the run stopped at the row limit. What it checked is listed below.');
    expect(partialBanner('record-size', LIMITS)).toBe('Partial: the run stopped at the size limit of a run’s record. What it checked is listed below.');
  });

  it('words a failure by its code with the run prefix dropped, and every other code with the general sentence', () => {
    expect(failureSentence('fan-deadline')).toBe(failureSentence('deadline'));
    expect(failureSentence('rapid-movement-limit-steps')).toBe('The check reached one of its limits. There is no result for this check.');
    expect(failureSentence('unknown')).toBe('The check could not finish. There is no result for this check.');
  });

  it('shows six characters of the plan’s derived identifier and of the run', () => {
    expect(planIdOf('look-for-me:3c9e1f0a1b2c3d4e5f607182')).toBe('3c9e1f');
    expect(planIdOf('3c9e1f0a1b')).toBe('3c9e1f');
    expect(runIdOf('7f3a9c00-0000-7000-8000-000000000001')).toBe('7f3a9c');
  });
});

/** Words that would judge a person, an entity or an intent, or read a check that did not run or failed as a result. The list lives in this test only. */
const JUDGING = /\b(guilty|innocent|suspect|suspects|suspicious|cleared|clean|fraud|fraudulent|criminal|launder|laundering|risky|safe)\b/i;
const AS_A_RESULT = /found nothing|nothing found|no match|no issues|nothing stood out|nothing suspicious|checked, found|is clear\b/i;

describe('the Checked list copy judges no one and reads no gap as a result', () => {
  const partialOf = (code: (typeof AGENT_CHECK_NOT_DONE_CODES)[number]): AgentCheckedListItem => ({ checkId: 'widen', version: { plan: 'p' }, state: 'partial', notDone: [code], figures: [] });
  const sentences = [
    ...Object.values(CHECKED_LIST_COPY),
    ...Object.values(CHECK_STATE_CHIPS),
    ...Object.values(NOT_RUN_WORDS).flatMap((words) => [words.chip, words.sentence]),
    ...ASSISTANT_STEP_CODES.map(failureSentence),
    ...AGENT_CHECK_NOT_DONE_CODES.map((code) => checkSentenceOf(partialOf(code), { fromAudit: false, incomplete: false, planChanged: false }) ?? ''),
    partialBanner('time', undefined),
  ];

  it('has no word that judges, in any sentence of the table', () => {
    for (const sentence of sentences) expect(sentence).not.toMatch(JUDGING);
  });

  it('never words a check that did not run or failed as a result', () => {
    for (const words of Object.values(NOT_RUN_WORDS)) expect(words.sentence).not.toMatch(AS_A_RESULT);
    for (const code of ASSISTANT_STEP_CODES) expect(failureSentence(code)).toMatch(/There is no result for this check\.$/);
  });

  it('the word lists can fail', () => {
    expect('The holder is suspicious').toMatch(JUDGING);
    expect('Checked, found nothing').toMatch(AS_A_RESULT);
  });
});
