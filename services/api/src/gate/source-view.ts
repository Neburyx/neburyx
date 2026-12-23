import { narrowSource, restrictionKeyOf, type Restriction } from '../mapping/narrow.js';
import type { SourceModel } from '../mapping/model.js';
import { allowlistFromMapping } from './allowlist.js';
import { normalizeModelOf, type NormalizeModel } from './normalize/model.js';
import type { SourceAllowlist } from './types.js';

/** One source as a person sees it: the mapping the requests are built from, and what the gate validates, writes and reads the answer with. */
export interface SourceView {
  readonly source: SourceModel;
  readonly allowlist: SourceAllowlist;
  readonly model: NormalizeModel;
  /** What the view leaves out; absent for the whole source. */
  readonly restriction?: Restriction;
}

const views = new WeakMap<SourceModel, Map<string, SourceView>>();

function build(source: SourceModel, restriction: Restriction | undefined): SourceView {
  if (restriction === undefined) return { source, allowlist: allowlistFromMapping(source), model: normalizeModelOf(source) };
  const narrowed = narrowSource(source, restriction);
  const { derivedRules: stopRules } = allowlistFromMapping({ ...source, derived: narrowed.stopRules });
  const hiddenLabels = narrowed.hiddenLabels;
  return {
    source: narrowed.source,
    restriction,
    allowlist: { ...allowlistFromMapping(narrowed.source), hidden: { labels: hiddenLabels, entityTypes: narrowed.hiddenEntityTypes }, ...(stopRules === undefined ? {} : { stopRules }) },
    model: { ...normalizeModelOf(narrowed.source, narrowed.stopRules), hidden: { labels: new Set(hiddenLabels), relationshipTypes: narrowed.hiddenRelationshipTypes } },
  };
}

/** The view of a source under a restriction, made once for each source model and restriction. */
export function sourceViewOf(source: SourceModel, restriction: Restriction | undefined): SourceView {
  const key = restrictionKeyOf(restriction);
  const held = views.get(source) ?? new Map<string, SourceView>();
  views.set(source, held);
  const view = held.get(key) ?? build(source, restriction);
  held.set(key, view);
  return view;
}
