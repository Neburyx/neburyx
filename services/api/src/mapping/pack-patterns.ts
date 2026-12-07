import { createHash } from 'node:crypto';
import type { PackPattern, PackPatternList } from '@neburyx/contracts';
import { PRESET_ANCHOR_BINDING } from './build.js';
import type { BuiltInDefinitionModel, PresetModel, SourceModel } from './model.js';

const presetPattern = (preset: PresetModel): PackPattern => ({
  id: preset.id,
  label: preset.name,
  anchorType: preset.bind[PRESET_ANCHOR_BINDING] ?? '',
  form: { kind: 'preset', template: preset.template, parameters: { ...preset.bind } },
});

const definitionPattern = (definition: BuiltInDefinitionModel): PackPattern => ({ id: definition.id, label: definition.name, anchorType: definition.definition.anchorType, form: { kind: 'definition', definition: definition.definition } });

/** The patterns of a source in the order its pack lists them, across presets and definitions. */
function orderedPatterns(source: SourceModel): readonly PackPattern[] {
  const definitions = source.builtInDefinitions ?? [];
  if (source.patternOrder === undefined) return [...source.presets.map(presetPattern), ...definitions.map(definitionPattern)];
  return source.patternOrder.flatMap((entry): PackPattern[] => {
    const found = entry.form === 'preset' ? source.presets.find((preset) => preset.id === entry.id) : definitions.find((definition) => definition.id === entry.id);
    if (found === undefined) return [];
    return [entry.form === 'preset' ? presetPattern(found as PresetModel) : definitionPattern(found as BuiltInDefinitionModel)];
  });
}

/**
 * The pack's patterns of a source for the plan, with the version of the ordered list: a hash of each entry's form and id in order, so it changes when the order or the membership changes, and names no value. A source the mapping does not hold has
 * an empty list.
 */
export function packPatternsOf(source: SourceModel | undefined): PackPatternList {
  const patterns = source === undefined ? [] : orderedPatterns(source);
  const version = createHash('sha256')
    .update(JSON.stringify(patterns.map((pattern) => [pattern.form.kind, pattern.id])))
    .digest('hex')
    .slice(0, 32);
  return { version: `patterns:${version}`, patterns };
}
