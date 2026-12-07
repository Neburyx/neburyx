import { judgeSentences } from '@neburyx-kit/grounded-answers';
import { askRunResultSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { checkedTextOf } from '../case-summary/judge.js';
import { ASSISTANT_CHECKS } from './check-options.js';
import { assembleResults } from './tool-answer.js';

const rows = askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'lowerBound', value: 150, scope: 'rows' }, nodes: [], edges: [], notices: [], warnings: [] } });
const { assembled } = assembleResults([{ tool: 'byId', result: rows }]);
const keptWith = (options?: typeof ASSISTANT_CHECKS) => {
  const checked = checkedTextOf(assembled, undefined, [], options);
  return (text: string): boolean => judgeSentences([{ text, cites: ['s1'] }], checked).kept.length === 1;
};

describe('the scope words of the Assistant tool turn', () => {
  it('states a figure of a scope the library has no words for with the noun the line writes, and refuses it stated of something else', () => {
    const kept = keptWith(ASSISTANT_CHECKS);
    expect(kept('The read returned ≥ 150 rows.')).toBe(true);
    expect(kept('The read returned ≥ 150 elements.')).toBe(false);
    expect(kept('The source holds ≥ 150 in total.')).toBe(false);
  });

  it('leaves the rule out of a text checked without the options', () => {
    expect(keptWith()('The read returned ≥ 150 elements.')).toBe(true);
  });
});
