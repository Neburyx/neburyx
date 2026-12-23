import { AppError } from '../../errors.js';
import { predicateRead } from './predicate-read.js';
import { andVisible, quoteName, visibleNode } from '../render.js';
import type { SourceAllowlist } from '../types.js';
import { conditionPredicateOf, usable, type ExpandBranch } from './expand-statement.js';
import type { PatternRequest, PatternStepRequest } from './pattern-request.js';
import { inWindow, instantOf } from './window-condition.js';

const where = (conditions: readonly string[]): string => (conditions.length === 0 ? '' : ` WHERE ${conditions.join(' AND ')}`);
const union = (branches: readonly string[]): string => branches.join(' UNION ALL ');
const range = (count: number): readonly number[] => Array.from({ length: count }, (_unused, index) => index + 1);

/** The branches of a step that cross the same way (direction) and read the same time property (or none): they are read by one `MATCH` over their relationship types. */
function groupsOf(step: PatternStepRequest): readonly { readonly direction: 'out' | 'in'; readonly observedAt: string | undefined; readonly types: readonly string[] }[] {
  const groups: { direction: 'out' | 'in'; observedAt: string | undefined; types: string[] }[] = [];
  for (const branch of step.branches) {
    const known = groups.find((group) => group.direction === branch.direction && group.observedAt === branch.observedAt);
    if (known === undefined) groups.push({ direction: branch.direction, observedAt: branch.observedAt, types: [branch.type] });
    else if (!known.types.includes(branch.type)) known.types.push(branch.type);
  }
  return groups;
}

const typesOf = (types: readonly string[]): string => types.map((type) => quoteName(type)).join('|');

function labelOf(allowlist: SourceAllowlist, type: string): string {
  const label = allowlist.entityLabels.get(type);
  if (label === undefined) throw new AppError('INVALID_REQUEST');
  return quoteName(label);
}

function stableIdOf(allowlist: SourceAllowlist, type: string): string {
  const property = allowlist.stableIds.get(type);
  if (property === undefined) throw new AppError('INVALID_REQUEST');
  return quoteName(property);
}

/** The conditions a step's rows must meet beyond the crossing: a node differing from every node earlier on the path, the step's conditions (read by position) and, for a branch with a time property, the step's window. */
function conditionsOf(request: PatternRequest, index: number, branchObservedAt: string | undefined): string[] {
  const step = request.steps[index - 1];
  if (step === undefined) throw new AppError('INVALID_REQUEST');
  const earlier = ['a', ...range(index - 1).map((hop) => `n${hop}`)];
  const at = `$steps[${index - 1}]`;
  const variables = { neighbor: `n${index}`, relationship: `r${index}` };
  return [
    ...(step.closes
      ? // a cycle's last step arrives at the anchor itself, which is the one earlier node it does not differ from; it never uses an earlier relationship again
        [`n${index} = a`, ...earlier.filter((name) => name !== 'a').map((name) => `n${index} <> ${name}`), ...range(index - 1).map((hop) => `r${index} <> r${hop}`)]
      : earlier.map((name) => `n${index} <> ${name}`)),
    ...step.conditions.map((condition, position) => conditionPredicateOf(condition, variables, `${at}.conditions[${position}]`)),
    ...(step.windowed && branchObservedAt !== undefined ? inWindow(`r${index}`, quoteName(branchObservedAt), `${at}.windowFrom`, `${at}.windowTo`) : []),
    ...(step.ordered && branchObservedAt !== undefined ? [`${instantOf(`r${index}`, quoteName(branchObservedAt))} >= t${index - 1}`] : []),
    ...(step.ordered && step.withinMinutes !== undefined && branchObservedAt !== undefined ? [`${instantOf(`r${index}`, quoteName(branchObservedAt))} <= t${index - 1} + duration({minutes: ${at}.withinMinutes})`] : []),
  ];
}

/** The reads of one step from the previous node (`a` for the first step): one `MATCH` for each way of crossing, joined by `UNION ALL`, each returning the arrived node and the relationship. */
function stepRead(allowlist: SourceAllowlist, request: PatternRequest, index: number): string {
  const step = request.steps[index - 1];
  if (step === undefined) throw new AppError('INVALID_REQUEST');
  const from = index === 1 ? 'a' : `n${index - 1}`;
  const imports = ['a', ...range(index - 1).map((hop) => `n${hop}`), ...(step.ordered ? [`t${index - 1}`] : []), ...(step.closes ? range(index - 1).map((hop) => `r${hop}`) : [])].join(', ');
  const timed = request.steps[index]?.ordered === true;
  const label = labelOf(allowlist, step.arrivesAt);
  return union(
    groupsOf(step).map((group) => {
      const relationship = `[r${index}:${typesOf(group.types)}]`;
      const shape = group.direction === 'out' ? `(${from})-${relationship}->(n${index}:${label})` : `(${from})<-${relationship}-(n${index}:${label})`;
      const time = timed && group.observedAt !== undefined ? `, ${instantOf(`r${index}`, quoteName(group.observedAt))} AS t${index}` : '';
      return `WITH ${imports} MATCH ${shape}${where([...visibleNode(`n${index}`, allowlist), ...conditionsOf(request, index, group.observedAt)])} RETURN n${index}, r${index}${time}`;
    }),
  );
}

/** The conditions a fan counts neighbours by: the step's own conditions and window, and nothing about the path (an earlier node is counted, and the time order is not applied). */
function fanConditions(request: PatternRequest, index: number, branchObservedAt: string | undefined): string[] {
  const step = request.steps[index - 1];
  if (step === undefined) throw new AppError('INVALID_REQUEST');
  const at = `$steps[${index - 1}]`;
  const variables = { neighbor: `n${index}`, relationship: `r${index}` };
  return [
    ...step.conditions.map((condition, position) => conditionPredicateOf(condition, variables, `${at}.conditions[${position}]`)),
    ...(step.windowed && branchObservedAt !== undefined ? inWindow(`r${index}`, quoteName(branchObservedAt), `${at}.windowFrom`, `${at}.windowTo`) : []),
  ];
}

/** The neighbours a fan counts, from the origin node (`a` for the first step, `n` for a later one): the arrivals of the step's reads, each with the step's conditions and window only. The caller counts them distinct and bounded, and only for an origin whose raw degree is within the count cap. */
function fanRead(allowlist: SourceAllowlist, request: PatternRequest, index: number, origin: 'a' | 'n'): string {
  const step = request.steps[index - 1];
  if (step === undefined) throw new AppError('INVALID_REQUEST');
  const label = labelOf(allowlist, step.arrivesAt);
  return union(
    groupsOf(step).map((group) => {
      const relationship = `[r${index}:${typesOf(group.types)}]`;
      const shape = group.direction === 'out' ? `(${origin})-${relationship}->(n${index}:${label})` : `(${origin})<-${relationship}-(n${index}:${label})`;
      return `WITH ${origin} MATCH ${shape}${where([...visibleNode(`n${index}`, allowlist), ...fanConditions(request, index, group.observedAt)])} RETURN n${index}`;
    }),
  );
}

/** The count of a fan from an origin whose `degree` was read: the distinct qualifying neighbours, read at most `$countCap + 1` of them, and only when the degree is within the cap (so the read never scans a supernode). */
const fannedRead = (allowlist: SourceAllowlist, request: PatternRequest, index: number, origin: 'a' | 'n'): string =>
  `CALL { WITH ${origin}, ${origin === 'a' ? 'degree0' : 'degree'} WITH ${origin} WHERE ${origin === 'a' ? 'degree0' : 'degree'} <= $countCap CALL { ${fanRead(allowlist, request, index, origin)} } WITH DISTINCT n${index} LIMIT $countCap + 1 RETURN count(*) AS ${origin === 'a' ? 'fanned0' : 'fanned'} }`;

/** The lines that read the fan of the first step at the anchor: the degree (bounded), the count of qualifying neighbours, and the two flags `heavy0` (the anchor is a supernode, not evaluated) and `fanOk0`. */
function anchorFanLines(allowlist: SourceAllowlist, request: PatternRequest): string[] {
  if (request.steps[0]?.fan === undefined) return [];
  return [
    `CALL { WITH a WITH a AS n CALL { ${degreeRead(allowlist, request, 1)} } WITH hit LIMIT $countCap + 1 RETURN count(*) AS degree0 }`,
    fannedRead(allowlist, request, 1, 'a'),
    'WITH a, degree0 > $countCap AS heavy0, fanned0 >= $steps[0].fan.atLeast AS fanOk0',
  ];
}

/** The anchor as a skipped supernode, as the list the result names it in. */
const anchorHeavy = (request: PatternRequest): string => (request.steps[0]?.fan === undefined ? '' : 'CASE WHEN heavy0 THEN [a] ELSE [] END');

/** The relationships a node has over the next step's types to a node that may be seen, one `MATCH` for each direction the step crosses, each read as a hit: counted with the bound of the count cap, whatever the step's conditions. */
function degreeRead(allowlist: SourceAllowlist, request: PatternRequest, next: number): string {
  const step = request.steps[next - 1];
  if (step === undefined) throw new AppError('INVALID_REQUEST');
  const directions = (['out', 'in'] as const).flatMap((direction) => {
    const types = [...new Set(step.branches.filter((branch: ExpandBranch) => branch.direction === direction).map((branch) => branch.type))];
    if (types.length === 0) return [];
    const relationship = `[:${typesOf(types)}]`;
    const shown = visibleNode('o', allowlist);
    const other = shown.length === 0 ? '()' : '(o)';
    return [`WITH n MATCH ${direction === 'out' ? `(n)-${relationship}->${other}` : `(n)<-${relationship}-${other}`}${where(shown)} RETURN 1 AS hit`];
  });
  return union(directions);
}

/** Whether a node between steps is on a stop-list: one of its type's stop-list properties is true. */
function stopCondition(request: PatternRequest, type: string): string {
  const properties = request.stopListed.get(type) ?? [];
  return properties.length === 0 ? 'false' : properties.map((property) => `coalesce(n.${quoteName(property)}, false) = true`).join(' OR ');
}

/** The anchor: the first node by element ID of the anchor's type with the stable ID. */
function anchorLineOf(allowlist: SourceAllowlist, request: PatternRequest): string {
  return `MATCH (a:${labelOf(allowlist, request.anchor)}) USING INDEX SEEK a:${labelOf(allowlist, request.anchor)}(${stableIdOf(allowlist, request.anchor)}) WHERE a.${stableIdOf(allowlist, request.anchor)} IN [$stableId, $stableInteger]${andVisible('a', allowlist)} WITH a ORDER BY elementId(a) LIMIT 1`;
}

const firstHop = (allowlist: SourceAllowlist, request: PatternRequest): string =>
  `CALL { WITH a${request.steps[0]?.fan === undefined ? '' : ', fanOk0, heavy0 WITH a WHERE fanOk0 AND NOT heavy0'} CALL { ${stepRead(allowlist, request, 1)} } WITH n1, r1${request.steps[1]?.ordered === true ? ', t1' : ''} LIMIT $countCap + 1 WITH collect({n1: n1, r1: r1${request.steps[1]?.ordered === true ? ', t1: t1' : ''}}) AS found RETURN size(found) > $countCap AS cut1, found[..$countCap] AS f1 }`;

/** The check before a step reads from the nodes the previous step reached: each distinct node's relationships over the step's types are counted with the bound of the count cap; above it the node is a supernode, which is not traversed, and a node on a stop-list is not traversed either. */
function checkBefore(allowlist: SourceAllowlist, request: PatternRequest, index: number): string {
  const previous = request.steps[index - 2];
  if (previous === undefined) throw new AppError('INVALID_REQUEST');
  const frontier = `f${index - 1}`;
  return `CALL { WITH ${frontier} UNWIND ${frontier} AS e WITH DISTINCT e.n${index - 1} AS n CALL { WITH n CALL { ${degreeRead(allowlist, request, index)} } WITH hit LIMIT $countCap + 1 RETURN count(*) AS degree } ${request.steps[index - 1]?.fan === undefined ? '' : `${fannedRead(allowlist, request, index, 'n')} `}WITH collect({n: n, degree: degree, ${request.steps[index - 1]?.fan === undefined ? '' : 'fanned: fanned, '}stopped: ${stopCondition(request, previous.arrivesAt)}}) AS checked RETURN [c IN checked WHERE c.degree > $countCap | c.n] AS heavy${index}, [c IN checked WHERE c.degree <= $countCap AND NOT c.stopped${request.steps[index - 1]?.fan === undefined ? '' : ` AND c.fanned >= $steps[${index - 1}].fan.atLeast`} | c.n] AS mids${index}, any(c IN checked WHERE c.stopped) AS stopped${index} }`;
}

/** The part of a later step that is the same for the run and the count: the frontier of the previous step, kept to the nodes its check let through, and the step's own read from each. */
function laterRead(allowlist: SourceAllowlist, request: PatternRequest, index: number): string {
  const earlier = range(index - 1).map((hop) => `n${hop}`);
  const bound = [...earlier.map((name) => `e.${name} AS ${name}`), ...(request.steps[index - 1]?.ordered === true ? [`e.t${index - 1} AS t${index - 1}`] : []), ...(request.steps[index - 1]?.closes === true ? range(index - 1).map((hop) => `e.r${hop} AS r${hop}`) : [])].join(', ');
  return `CALL { WITH a, f${index - 1}, mids${index} UNWIND f${index - 1} AS e WITH a, e, mids${index} WHERE e.n${index - 1} IN mids${index} WITH a, e, ${bound} CALL { ${stepRead(allowlist, request, index)} }`;
}

function laterHop(allowlist: SourceAllowlist, request: PatternRequest, index: number): string {
  return `${laterRead(allowlist, request, index)} WITH e, n${index}, r${index}${request.steps[index]?.ordered === true ? `, t${index}` : ''} LIMIT $countCap + 1 WITH collect(e{.*, n${index}: n${index}, r${index}: r${index}${request.steps[index]?.ordered === true ? `, t${index}: t${index}` : ''}}) AS found RETURN size(found) > $countCap AS cut${index}, found[..$countCap] AS f${index} }`;
}

/** The members of the stored edges of the shown path for a hop whose relationship rows have no stable ID: every relationship of the type between the two ends, at most `$countCap + 1` of them for each edge. */
function membersOf(request: PatternRequest): { readonly reads: readonly string[]; readonly names: readonly string[] } {
  const reads: string[] = [];
  const names: string[] = [];
  request.steps.forEach((step, offset) => {
    const types = [...new Set(step.branches.filter((branch) => branch.stableId === undefined).map((branch) => quoteName(branch.type)))];
    if (types.length === 0) return;
    const edge = `r${offset + 1}`;
    names.push(`members${offset + 1}`);
    reads.push(`CALL { WITH m WITH m, startNode(m.${edge}) AS s, endNode(m.${edge}) AS e OPTIONAL MATCH (s)-[rr:${types.join('|')}]->(e) WHERE type(rr) = type(m.${edge}) WITH rr LIMIT $countCap + 1 RETURN collect(rr) AS members${offset + 1} }`);
  });
  return { reads, names };
}

/**
 * The statement of a pattern run, from the mapping and the request. The anchor is the first node by element ID with the stable ID. Each step reads, from the nodes the previous step reached, the relationships over its listed types
 * in its direction to nodes of its arrival type that meet its conditions and its window, at most `$countCap + 1` rows for the step, each row carrying its whole path. A node on the path never appears twice on it. Before a step reads from the
 * nodes the previous one reached, a node with more relationships over the step's types than `$countCap` is a supernode and is not traversed, and a node of a type on a stop-list that is on it is not traversed either. The matches are the
 * nodes the last step reached, once each by the first path to them in the order of the stable IDs along the path, those with a usable stable ID only, ordered by their stable ID as text and then by element ID, the ones after the position of a cursor (`$cursor`, absent on the first page), at most `$limit + 1`. Every name comes from the allowlist and every request value is a parameter.
 */
export function patternStatementOf(allowlist: SourceAllowlist, request: PatternRequest): string {
  const count = request.steps.length;
  const lines = [anchorLineOf(allowlist, request), ...anchorFanLines(allowlist, request), firstHop(allowlist, request)];
  for (const index of range(count).slice(1)) lines.push(checkBefore(allowlist, request, index), laterHop(allowlist, request, index));
  const hops = range(count);
  const later = hops.slice(1);
  const bounded = hops.map((index) => `cut${index}`).join(' OR ');
  const heavy = [...later.map((index) => `heavy${index}`), ...(anchorHeavy(request) === '' ? [] : [anchorHeavy(request)])].join(' + ') || '[]';
  const stopped = later.length === 0 ? 'false' : later.map((index) => `stopped${index}`).join(' OR ');
  const order = [`p.n${count}.${stableIdOf(allowlist, request.steps[count - 1]?.arrivesAt ?? '')}`, ...hops.slice(0, -1).map((index) => `p.n${index}.${stableIdOf(allowlist, request.steps[index - 1]?.arrivesAt ?? '')}`)].join(', ');
  const endId = `x.${stableIdOf(allowlist, request.steps[count - 1]?.arrivesAt ?? '')}`;
  const after = `$cursor IS NULL OR key > $cursor.endKey OR (key = $cursor.endKey AND elementId(x) > $cursor.endElement)`;
  lines.push(
    `WITH a, ${bounded} AS bounded, ${heavy} AS heavy, ${stopped} AS stopListed, f${count} AS paths`,
    `CALL { WITH paths UNWIND paths AS p WITH p ORDER BY ${order} WITH p.n${count} AS x, collect(p)[0] AS best WHERE ${usable(predicateRead(endId))} WITH x, best, toString(${endId}) AS key WHERE ${after} WITH x, best, key ORDER BY key, elementId(x) LIMIT $limit + 1 RETURN collect(best) AS ms }`,
    'UNWIND CASE WHEN size(ms) = 0 THEN [null] ELSE ms END AS m',
  );
  const members = membersOf(request);
  lines.push(...members.reads);
  const mids = `[${hops.slice(0, -1).map((index) => `m.n${index}`).join(', ')}]`;
  const rels = hops.map((index) => `m.r${index} AS r${index}`).join(', ');
  const cut = members.names.length === 0 ? '' : `, ${members.names.join(', ')}, ${members.names.map((name) => `size(${name}) > $countCap`).join(' OR ')} AS membersCut`;
  lines.push(`RETURN a, bounded, heavy[..$limit] AS heavy, stopListed, m.n${count} AS x, toString(m.n${count}.${stableIdOf(allowlist, request.steps[count - 1]?.arrivesAt ?? '')}) AS endKey, elementId(m.n${count}) AS endElement, $endType AS endType, ${mids} AS mid, ${rels}, ${count} AS hops${cut} ORDER BY endKey, endElement`);
  return lines.join('\n');
}

/**
 * The statement of the count of a pattern run, from the mapping and the request: the entities the last step reaches, each once, streamed and stopped at `$countCap + 1`, counted. The anchor, the first step, the check before each
 * later step and the steps before the last are the run's own fragments, with the run's own bounds (a step is cut at `$countCap + 1` rows, a node with more relationships over the next step's types than `$countCap` is a supernode and a
 * node on a stop-list is not traversed); the last step reads from the frontier the same way a later step does, but streams its distinct arrivals instead of collecting paths, because the run keeps at most `$countCap` paths for a step
 * and so could never read more than the cap. Each read returns at most `$countCap + 1` rows; the scan of the last step is bounded by the degree check, except from the anchor of a one-step pattern, which has none (as the run's first
 * step). One row: `matches` (at most `$countCap + 1`), `bounded` (a step before the last was cut), `stopListed` and `supernodes` (an entity was left out because it is on a stop-list or has too many relationships, and how many
 * supernodes); no row when the anchor is not found. It returns numbers and flags only.
 */
export function patternCountStatementOf(allowlist: SourceAllowlist, request: PatternRequest): string {
  const count = request.steps.length;
  const anchor = anchorLineOf(allowlist, request);
  if (count === 1) {
    const fanned = request.steps[0]?.fan !== undefined;
    return [
      anchor,
      ...anchorFanLines(allowlist, request),
      `CALL { WITH a${fanned ? ', fanOk0, heavy0 WITH a WHERE fanOk0 AND NOT heavy0' : ''} CALL { ${stepRead(allowlist, request, 1)} } WITH DISTINCT n1 LIMIT $countCap + 1 RETURN count(n1) AS matches }`,
      `RETURN matches, false AS bounded, false AS stopListed, ${fanned ? 'CASE WHEN heavy0 THEN 1 ELSE 0 END' : '0'} AS supernodes`,
    ].join('\n');
  }
  const lines = [anchor, ...anchorFanLines(allowlist, request), firstHop(allowlist, request)];
  for (const index of range(count).slice(1)) {
    lines.push(checkBefore(allowlist, request, index));
    lines.push(index < count ? laterHop(allowlist, request, index) : `${laterRead(allowlist, request, index)} WITH DISTINCT n${index} LIMIT $countCap + 1 RETURN count(n${index}) AS matches }`);
  }
  const before = range(count - 1);
  const later = range(count).slice(1);
  const bounded = before.map((index) => `cut${index}`).join(' OR ');
  const stopped = later.map((index) => `stopped${index}`).join(' OR ');
  const heavy = [...later.map((index) => `heavy${index}`), ...(anchorHeavy(request) === '' ? [] : [anchorHeavy(request)])].join(' + ');
  lines.push(`RETURN matches, ${bounded} AS bounded, ${stopped} AS stopListed, size(${heavy}) AS supernodes`);
  return lines.join('\n');
}
