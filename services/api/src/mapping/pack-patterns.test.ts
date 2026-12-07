import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { patternDefinitionSchema, PRESET_TEMPLATES, type PackPattern } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { presetTemplateOf } from '../patterns/preset-template.js';
import { parseMapping } from './load.js';
import type { SourceModel } from './model.js';
import { packPatternsOf } from './pack-patterns.js';

const PACKS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'domain-packs');
const MAPPING_FILE = 'neburyx.yaml';
const packs = readdirSync(PACKS_ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();

interface RawPattern {
  readonly id: string;
  readonly name: string;
  readonly template?: string;
  readonly bind?: Record<string, string>;
  readonly definition?: { readonly anchorType: string };
}
interface RawFile {
  sources: { patterns?: RawPattern[] }[];
}

const textOf = (pack: string): string => readFileSync(join(PACKS_ROOT, pack, MAPPING_FILE), 'utf8');
const sourceOf = (text: string): SourceModel => {
  const [source] = parseMapping(text, MAPPING_FILE).sources;
  if (source === undefined) throw new Error('expected one source');
  return source;
};
function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('expected a value');
  return value;
}
const rawPatternsOf = (text: string): RawPattern[] => (parse(text) as RawFile).sources[0]?.patterns ?? [];

describe('the patterns of a pack for the plan', () => {
  it.each(packs)('are the %s pack\'s own, in its order, with each id, label, start type and form, and no query text', (pack) => {
    const text = textOf(pack);
    const list = packPatternsOf(sourceOf(text));
    const raw = rawPatternsOf(text);
    expect(list.patterns.map((pattern) => pattern.id)).toEqual(raw.map((pattern) => pattern.id));
    list.patterns.forEach((pattern, at) => {
      const from = must(raw[at]);
      expect(pattern.label).toBe(from.name);
      if (from.definition !== undefined) {
        expect(pattern).toEqual({ id: from.id, label: from.name, anchorType: from.definition.anchorType, form: { kind: 'definition', definition: patternDefinitionSchema.parse(from.definition) } });
      } else {
        expect(pattern).toEqual({ id: from.id, label: from.name, anchorType: from.bind?.['anchor'], form: { kind: 'preset', template: from.template, parameters: from.bind } });
      }
    });
    expect(JSON.stringify(list)).not.toMatch(/\b(MATCH|RETURN|WHERE|CALL)\b/);
    expect(list.version).toMatch(/^patterns:[0-9a-f]{32}$/);
  });

  it('differs between the two packs', () => {
    const [first, second] = packs.map((pack) => packPatternsOf(sourceOf(textOf(pack))));
    expect(packs.length).toBeGreaterThanOrEqual(2);
    expect(must(first).patterns.map((pattern) => pattern.id)).not.toEqual(must(second).patterns.map((pattern) => pattern.id));
    expect(must(first).version).not.toBe(must(second).version);
  });

  it('gives each form to the gate\'s existing pattern path: a definition to the compiler\'s schema, a preset to its built-in template', () => {
    const all: PackPattern[] = packs.flatMap((pack) => [...packPatternsOf(sourceOf(textOf(pack))).patterns]);
    const forms = new Set(all.map((pattern) => pattern.form.kind));
    expect(forms).toEqual(new Set(['definition', 'preset']));
    for (const pattern of all) {
      if (pattern.form.kind === 'definition') expect(patternDefinitionSchema.safeParse(pattern.form.definition).success).toBe(true);
      else {
        expect(PRESET_TEMPLATES).toContain(pattern.form.template);
        expect(presetTemplateOf({ id: pattern.id, name: pattern.label, template: pattern.form.template, bind: pattern.form.parameters, labels: {} }).templateId).toMatch(/\S/);
      }
    }
  });

  it('keeps an interleaved order, and a swap of a definition and a preset changes the list\'s version though the mapping\'s hash stays', () => {
    const pack = packs.find((name) => { const raw = rawPatternsOf(textOf(name)); return raw.some((p) => p.definition !== undefined) && raw.some((p) => p.definition === undefined); });
    if (pack === undefined) throw new Error('a pack with both forms');
    const file = parse(textOf(pack)) as RawFile;
    const patterns = must(must(file.sources[0]).patterns);
    const firstDefinition = patterns.findIndex((pattern) => pattern.definition !== undefined);
    // interleave: the first definition moves to the front, before every preset
    const interleaved = [must(patterns[firstDefinition]), ...patterns.filter((_, at) => at !== firstDefinition)];
    const swappedText = stringify({ ...file, sources: [{ ...file.sources[0], patterns: interleaved }] });
    const before = sourceOf(textOf(pack));
    const after = sourceOf(swappedText);
    expect(packPatternsOf(after).patterns.map((pattern) => pattern.id)).toEqual(interleaved.map((pattern) => pattern.id));
    expect(after.configHash).toBe(before.configHash);
    expect(packPatternsOf(after).version).not.toBe(packPatternsOf(before).version);
  });

  it('is empty for a source the mapping does not hold, with a version of its own', () => {
    expect(packPatternsOf(undefined)).toEqual({ version: expect.stringMatching(/^patterns:/), patterns: [] });
  });
});
