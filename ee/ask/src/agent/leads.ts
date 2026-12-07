import { AGENT_FINDING_NOT_DONE_MAX, AGENT_LEAD_NOT_DONE_CODES, AGENT_RUN_MAX_LEAD_REFERENCES, type AgentRunLead, type AgentStepFinding } from '@neburyx/contracts';

type Reason = AgentRunLead['reason'];

/** The reason a lead takes from the kind of its finding: one reason a lead, from a closed list of neutral codes. */
const REASON_OF: Readonly<Record<AgentStepFinding['kind'], Reason>> = {
  'pattern-match': 'repeated-structure',
  'shared-identifier': 'shared-connection',
  group: 'shared-connection',
  cycle: 'cycle',
  flow: 'connecting-path',
};

/** Whether a key names an entity: a cycle through one entity is a relationship from it back to itself. */
const isEntityKey = (reference: string): boolean => reference.startsWith('["node",');

/** The reason of a finding: a cycle through one entity alone is a self-loop, a cycle of length 1, labelled as such. */
const reasonOf = (finding: AgentStepFinding): Reason => (finding.kind === 'cycle' && new Set(finding.references.filter(isEntityKey)).size === 1 ? 'self-loop' : REASON_OF[finding.kind]);

/** The rank of each kind of finding: a match of the pack's own pattern first, then what entities share, then the paths, then the groups. */
const KIND_RANK: Readonly<Record<AgentStepFinding['kind'], number>> = { 'pattern-match': 0, 'shared-identifier': 1, cycle: 2, flow: 3, group: 4 };

const NOT_DONE: ReadonlySet<string> = new Set(AGENT_LEAD_NOT_DONE_CODES);

/** The elements of a lead's finding: its own size where it has a number, else the references the lead keeps. */
const elementsOf = (candidate: Candidate): number => {
  const size = candidate.lead.finding?.size;
  return size === undefined || size.quality === 'unknown' ? candidate.lead.references.length : size.value;
};

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const contentOf = (candidate: Candidate): string => JSON.stringify([KIND_RANK[candidate.kind], candidate.lead.finding?.position ?? -1, candidate.lead.finding?.partial === true, candidate.lead]);

/** A lead as the plan builds it, with what the ranking reads. */
interface Candidate {
  readonly lead: AgentRunLead;
  readonly kind: AgentStepFinding['kind'];
  /** The lead's stable key: its references in order, so two equal leads are one and ties always break the same way. */
  readonly key: string;
  /** The distinct pattern positions whose matches share at least one reference with the lead. */
  readonly patterns: number;
  /** The selected elements the lead holds: the keys the run read at hop 0. */
  readonly touched: number;
  /** The fewest hops from the selection at which the run first read one of the lead's references; past the widening's hops when no step of the selection or the widening read any. */
  readonly distance: number;
}

/**
 * The ranking of the leads, a function of the findings and the hops the run read them at: more selected elements held first, then more elements in the finding, then more distinct patterns supporting the lead, then nearer the selection, then a match of the pack's patterns before the other kinds, a whole
 * finding before a partial one, a larger finding before a smaller one (by its references), and the stable key last, so the same findings in any order give the same order. Its version is part of the plan's.
 */
const rankLeads = (candidates: readonly Candidate[]): Candidate[] =>
  [...candidates].sort((a, b) => {
    const touched = b.touched - a.touched;
    if (touched !== 0) return touched;
    const elements = elementsOf(b) - elementsOf(a);
    if (elements !== 0) return elements;
    const patterns = b.patterns - a.patterns;
    if (patterns !== 0) return patterns;
    const distance = a.distance - b.distance;
    if (distance !== 0) return distance;
    const kind = KIND_RANK[a.kind] - KIND_RANK[b.kind];
    if (kind !== 0) return kind;
    const partial = Number(a.lead.finding?.partial === true) - Number(b.lead.finding?.partial === true);
    if (partial !== 0) return partial;
    const size = b.lead.references.length - a.lead.references.length;
    if (size !== 0) return size;
    return compare(a.key, b.key);
  });

export interface BuiltLeads {
  /** The leads to store, ranked and cut to the plan's shown leads. */
  readonly leads: readonly AgentRunLead[];
  /** The findings that named no element a step of the run returned: dropped, never shown. */
  readonly dropped: number;
  /** The citable leads past the plan's shown leads: not stored. */
  readonly notShown: number;
}

/**
 * The leads of a run's findings: each finding is a lead of its one reason, citing only the keys a step of this run returned (`citable`), in their stable-key order and at most the record's references a lead; one left with no citable key is
 * dropped and counted. Two findings that name the same keys for the same reason are one lead. The lead keeps the finding's position, partial flag, the not-done codes of the closed list and the finding's own size, which may be larger than
 * the references it keeps. The leads are ranked and cut by rank to `shown`; `hops` gives the hop at which the run first read a key (0 for the selection's).
 */
export function buildLeads(findings: readonly AgentStepFinding[], citable: ReadonlySet<string>, shown: number, hops: ReadonlyMap<string, number> = new Map()): BuiltLeads {
  let dropped = 0;
  const built: Candidate[] = [];
  let farthest = 1;
  for (const hop of hops.values()) if (hop + 1 > farthest) farthest = hop + 1;
  const matches = findings.filter((finding) => finding.kind === 'pattern-match' && finding.position !== undefined);
  for (const finding of findings) {
    const references = [...new Set(finding.references.filter((reference) => citable.has(reference)))].sort();
    if (references.length === 0) {
      dropped += 1;
      continue;
    }
    const kept = references.slice(0, AGENT_RUN_MAX_LEAD_REFERENCES);
    const reason = reasonOf(finding);
    const lead: AgentRunLead = {
      reason,
      references: kept,
      finding: {
        ...(finding.position === undefined ? {} : { position: finding.position }),
        partial: finding.partial,
        notDone: [...new Set(finding.notDone.filter((code) => NOT_DONE.has(code)))].slice(0, AGENT_FINDING_NOT_DONE_MAX) as NonNullable<AgentRunLead['finding']>['notDone'],
        size: finding.size,
      },
    };
    const mine = new Set(references);
    const patterns = new Set(matches.filter((match) => match.references.some((reference) => mine.has(reference))).map((match) => match.position)).size;
    const distance = Math.min(farthest, ...references.map((reference) => hops.get(reference) ?? farthest));
    const touched = references.filter((reference) => hops.get(reference) === 0).length;
    built.push({ lead, kind: finding.kind, key: JSON.stringify([reason, kept]), patterns, touched, distance });
  }
  // of two findings with the same kept keys for the same reason, the one first in a fixed order of their whole content is kept, so the input's order never decides
  const unique = new Map<string, Candidate>();
  for (const candidate of [...built].sort((a, b) => compare(contentOf(a), contentOf(b)))) if (!unique.has(candidate.key)) unique.set(candidate.key, candidate);
  const ranked = rankLeads([...unique.values()]);
  return { leads: ranked.slice(0, shown).map((candidate) => candidate.lead), dropped, notShown: Math.max(0, ranked.length - shown) };
}
