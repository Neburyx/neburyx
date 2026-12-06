import { checkedTextOf as checkedTextOfLibrary } from '@neburyx-kit/grounded-answers';
import { askRunResultSchema, type AskRunResult } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { analysisRig, link, node, rolesOf, SHAPES } from '../testing/analysis-rig.js';
import { analysisReadOf } from '../assistant/starter-read.js';
import { ASSISTANT_CHECKS } from '../assistant/check-options.js';
import { assembleResults } from '../assistant/tool-answer.js';
import { checkedTextOf, evidenceOf } from './judge.js';

const PRODUCT: AskRunResult = askRunResultSchema.parse({ templateId: 'file-query', result: { status: 'ok', intent: 'byId', count: { quality: 'exact', value: 1, scope: 'rows' }, nodes: [], edges: [], notices: [], warnings: [] } });

/** The text of an answer after a read and an analysis, as the Assistant turn assembles it: lines with counts, a finding line with the parts the analysis examined. */
async function assembledOfAnalysis() {
  const [s] = SHAPES;
  if (s === undefined) throw new Error('no shape');
  const [a1, a2, held] = [node(s.party, 'A1'), node(s.party, 'A2'), node(s.ident, 'I1')];
  const rig = analysisRig({ nodes: [a1, a2, held], edges: [link(s.plainRel, a1, held, 'E1'), link(s.plainRel, a2, held, 'E2')], roles: rolesOf(s) });
  const { text } = await rig.call('shared_identifiers', { basis: 'node' });
  const [first = '', ...sentences] = text.split('\n');
  const starter = analysisReadOf('shared_identifiers', first, sentences);
  if (starter === undefined) throw new Error('the result is not a usable result');
  return assembleResults([{ tool: 'byId', result: PRODUCT }, { tool: 'shared_identifiers', starter }]).assembled;
}

describe('the product\'s copy of the checked text', () => {
  it('keeps every field the library built, so that no rule the library turned on silently stops applying', async () => {
    const assembled = await assembledOfAnalysis();
    const built = checkedTextOfLibrary(evidenceOf(assembled), ASSISTANT_CHECKS);
    if (!built.ok) throw new Error('the evidence was refused');
    const copied = checkedTextOf(assembled, undefined, [], ASSISTANT_CHECKS);
    const fields = Object.entries(built.value).filter(([, value]) => value !== undefined).map(([field]) => field);
    expect(fields).toEqual(expect.arrayContaining(['lineCounts', 'readParts', 'scopeWords', 'comparisons']));
    for (const field of fields) expect(copied, field).toHaveProperty(field);
  });

  it('gives the rules of scope and comparison only to a caller that opts in, and the parts of an analysis to every caller', async () => {
    const assembled = await assembledOfAnalysis();
    const plain = checkedTextOf(assembled);
    expect([plain.scopeWords, plain.comparisons, plain.lineCounts]).toEqual([undefined, undefined, undefined]);
    expect(plain.readParts?.get('s2')).toEqual([{ name: 'shared identifier', examined: 'full' }]);
  });
});
