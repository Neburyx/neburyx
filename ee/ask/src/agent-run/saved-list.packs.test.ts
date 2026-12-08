import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { entityViewKey, type PackPatternList } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { checkedListOf } from './checked-list.js';
import { LIST, PERSON, SOURCE, call, finishedRun, step } from './checked-list-test-support.js';
import { saveRig, showRig } from './save-route-test-support.js';

/** Two packs of different shapes, each with its own entity type, relationship type and patterns; their values are distinctive, so a search for them can only find a leak. */
const PACKS = [
  { name: 'pack one', type: 'Holder', relationship: 'SHARES_DEVICE', label: 'Holders sharing a device', values: ['HOLDER-VAL-7731', 'HOLDER-VAL-7732', 'DEVICE-VAL-0091'] },
  { name: 'pack two', type: 'Shipment', relationship: 'ROUTED_VIA', label: 'Shipments through one depot', values: ['SHIP-VAL-5501', 'SHIP-VAL-5502', 'DEPOT-VAL-4410'] },
] as const;

type Pack = (typeof PACKS)[number];

const keyOf = (pack: Pack, value: string): string => entityViewKey({ sourceId: SOURCE, entityType: pack.type, stableId: value });
const patternsOf = (pack: Pack): PackPatternList => ({ version: LIST, patterns: [{ id: `${pack.type}-a`, label: pack.label, anchorType: pack.type, form: { kind: 'preset', template: 'shared-attribute', parameters: {} } }] });

const runOn = (pack: Pack) => {
  const [first = '', second = '', third = ''] = pack.values;
  return finishedRun({
    patternsConsidered: 1,
    summary: [step('read-selection', 'done'), step('widen', 'done'), step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'p0' }])],
    entries: [call('s1', 'read-selection', 'ok', { references: [keyOf(pack, first)] }), call('w1', 'widen', 'ok', { references: [keyOf(pack, second), keyOf(pack, third)] }), call('p0', 'run-patterns', 'ok', { kind: 'pattern', tool: 'pack_pattern_0', references: [keyOf(pack, first), keyOf(pack, third)] })],
  });
};

/** The words a pack's mapping gives its data: entity labels, relationship types and property names, as the mapping spells them. */
function packWords(): string[] {
  const root = fileURLToPath(new URL('../../../../domain-packs/', import.meta.url));
  const words = new Set<string>();
  for (const pack of readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const text = readFileSync(`${root}${pack.name}/neburyx.yaml`, 'utf8');
    for (const match of text.matchAll(/^\s+label: ([A-Z][A-Za-z]+)$/gm)) words.add(match[1] ?? '');
    for (const match of text.matchAll(/^\s+stable_id: ([a-z]+[A-Z][A-Za-z]*)$/gm)) words.add(match[1] ?? '');
    for (const match of text.matchAll(/^\s+- type: ([A-Z][A-Z_]{3,})$/gm)) words.add(match[1] ?? '');
  }
  words.delete('');
  return [...words];
}

const FEATURE_FILES = ['saved-list.ts', 'saved-list-store.ts', 'save-route-test-support.ts', 'save-route.test.ts', 'save-refusals.test.ts', 'save-stale.test.ts', 'display-route.test.ts', 'saved-list.no-values.test.ts', 'saved-list-store.test.ts', 'saved-list.packs.test.ts'];

describe('a saved checked list on two packs', () => {
  for (const pack of PACKS) {
    it(`BothPacksAndNoVocabulary: saves and shows the list of a run on ${pack.name}, with its own label and keys, and no value of its data`, async () => {
      const row = runOn(pack);
      const rig = saveRig({ row, patterns: patternsOf(pack) });
      await rig.save();
      const document = rig.rows.get(PERSON)?.document;
      if (document === undefined) throw new Error('the run was not saved');
      expect(document.items.map((item) => item.check)).toEqual(checkedListOf(row, [pack.label]).items);
      expect(document.items.find((item) => item.check.checkId === 'run-patterns:0')?.check.label).toBe(pack.label);
      expect(new Set(document.references)).toEqual(new Set(row.entries.flatMap((entry) => entry.references)));
      const shown = await showRig({ stored: { document, saverName: 'One' } }).show();
      expect(shown.list.items).toEqual(document.items.map((item) => item.check));
      const answers = JSON.stringify([shown, rig.writer.events, rig.queued]);
      for (const value of pack.values) expect(answers, value).not.toContain(value);
    });
  }

  it('names no word of a real pack in the code, the copy or the tests of the module', () => {
    const words = packWords();
    expect(words.length).toBeGreaterThan(10);
    for (const file of FEATURE_FILES) {
      const text = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
      for (const word of words) expect(new RegExp(`\\b${word}\\b`).test(text), `${file} names ${word}`).toBe(false);
    }
  });
});
