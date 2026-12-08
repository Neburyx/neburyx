import './tracing-guard-load.js';
import type { ToolResult } from '@neburyx-kit/contracts';
import { AGENT_FINDING_NOT_DONE_MAX, AGENT_FINDING_REFERENCES_MAX, type AgentStepFinding } from '@neburyx/contracts';
import type { HostTool } from './host-dispatch.js';
import { refsOfCitations, viewKeysOf } from './read-record.js';
import type { FanSide } from './fan-members.js';
import { fanCounterparties, type AnalysisToolName } from './starter-analysis.js';

type FindingKind = AgentStepFinding['kind'];

/** Where each analysis tool lists its findings in its output, the kind each is, and the prefix of the not-done codes that concern it (none: every code of the result does). */
const LISTS: Readonly<Record<AnalysisToolName, readonly { readonly field: string; readonly kind: FindingKind; readonly codes?: string; readonly side?: FanSide }[]>> = {
  find_cycles: [{ field: 'cycles', kind: 'cycle' }],
  rank_and_group: [{ field: 'groups', kind: 'group' }],
  flow_summary: [
    { field: 'fanIn', kind: 'flow', codes: 'fan-', side: 'in' },
    { field: 'fanOut', kind: 'flow', codes: 'fan-', side: 'out' },
    { field: 'rapidMovement', kind: 'flow', codes: 'rapid-movement-' },
  ],
  shared_identifiers: [{ field: 'groups', kind: 'shared-identifier' }],
};

const CODE = /^[a-z][a-z0-9-]{0,47}$/;
/** The codes of what the input lacked, which concern every part of a result, whatever its prefix. */
const INPUT_CODES: ReadonlySet<string> = new Set(['budget', 'edges-without-end', 'no-relationship-read', 'widening-cut']);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/**
 * The element references one finding names, as the library gives them: an entity, a stored, aggregate or derived relationship taken whole, and a link through an intermediary as its intermediary and its two legs; any other member is searched
 * for references and never read as a value.
 */
function refsIn(value: unknown, into: unknown[]): void {
  if (Array.isArray(value)) {
    for (const each of value) refsIn(each, into);
    return;
  }
  if (!isRecord(value)) return;
  const { form } = value;
  if (form === 'stored' || form === 'aggregate' || form === 'derived') {
    into.push(value);
    return;
  }
  if (form === undefined && isText(value['sourceId']) && isText(value['entityType']) && isText(value['stableId'])) {
    into.push(value);
    return;
  }
  for (const member of Object.values(value)) refsIn(member, into);
}

/** A fan names its centre, then the counterparties its windowed links join it to on its side. */
function withCounterparties(item: unknown, side: FanSide): string[] {
  const centre = isRecord(item) ? item['node'] : undefined;
  if (!isRecord(centre)) return keysOf(item);
  const { sourceId, entityType, stableId } = centre;
  if (!isText(sourceId) || !isText(entityType) || !isText(stableId)) return keysOf(item);
  return keysOf([item, ...fanCounterparties(side, { sourceId, entityType, stableId })]);
}

/** The view keys of one finding's references, each once, in the order the library listed them. */
function keysOf(item: unknown): string[] {
  const refs: unknown[] = [];
  refsIn(item, refs);
  return viewKeysOf(refsOfCitations({ status: 'ok', output: {}, citations: refs.map((ref) => ({ kind: 'element', ref })) } as unknown as ToolResult));
}

/**
 * The typed, value-free findings of one analysis tool's result: one for each cycle, group, flow or shared identifier the result lists, naming the element references of that finding only, partial with the result's not-done codes that
 * concern it when the result is partial, and its size the count of its members before they are cut to a finding's most references: exact only when every member is named and the part is whole, otherwise a lower bound. A refused or failed result has none; the dispatch keeps only references the step's read returned.
 */
export function analysisFindings(tool: AnalysisToolName): NonNullable<HostTool['findings']> {
  return (_args, result) => {
    if (result.status !== 'ok' && result.status !== 'partial') return [];
    const output = result.output as Record<string, unknown>;
    const omitted = result.status === 'partial' ? result.omitted.map((entry) => entry.code).filter((code) => CODE.test(code)) : [];
    return LISTS[tool].flatMap(({ field, kind, codes, side }) => {
      const items = output[field];
      if (!Array.isArray(items)) return [];
      const notDone = [...new Set(codes === undefined ? omitted : omitted.filter((code) => code.startsWith(codes) || INPUT_CODES.has(code)))].slice(0, AGENT_FINDING_NOT_DONE_MAX);
      // a part of a result is partial when the result is and, for a tool of several parts, when a code of its own part, or of the input every part read, says what it did not do
      const partial = result.status === 'partial' && (codes === undefined || notDone.length > 0);
      return items.flatMap((item): AgentStepFinding[] => {
        const members = side === undefined ? keysOf(item) : withCounterparties(item, side);
        const references = members.slice(0, AGENT_FINDING_REFERENCES_MAX);
        if (references.length === 0) return [];
        const whole = !partial && members.length === references.length;
        return [{ kind, references, partial, notDone, size: { quality: whole ? 'exact' : 'lowerBound', value: members.length } }];
      });
    });
  };
}
