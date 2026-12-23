/**
 * Reads a statement the way its scopes run and reports every node a pattern takes in without refusing a label: a name bound for the first time must be refused before anything chooses, counts or returns it, and a node
 * with no name cannot be refused at all. It knows the shapes the gate writes, not the whole of Cypher.
 */
export function unrefusedNodes(cypher: string, label: string): readonly string[] {
  const found: string[] = [];
  walk(cypher, new Set(), false, label, found);
  return found;
}

// `STARTS WITH` and `ENDS WITH` compare text; they are not the clause
const CLAUSE = /\b(?:OPTIONAL MATCH|MATCH|WHERE|USING|RETURN|(?<!STARTS |ENDS )WITH|UNWIND|CALL|ORDER BY|LIMIT|UNION ALL|UNION)\b/g;
const NAME = /^[A-Za-z_]\w*$/;

/** The index of the brace that closes the one at `open`. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    if (text[index] === '}' && (depth -= 1) === 0) return index;
  }
  throw new Error('a statement has a brace that is not closed');
}

/** The parts of a comma list, a comma inside brackets not counting. */
function itemsOf(list: string): readonly string[] {
  const items: string[] = [];
  let [depth, from] = [0, 0];
  for (let index = 0; index < list.length; index += 1) {
    if ('([{'.includes(list[index] ?? '')) depth += 1;
    if (')]}'.includes(list[index] ?? '')) depth -= 1;
    if (list[index] === ',' && depth === 0) {
      items.push(list.slice(from, index));
      from = index + 1;
    }
  }
  return [...items, list.slice(from)].map((item) => item.trim().replace(/^DISTINCT /, ''));
}

interface Clause {
  readonly keyword: string;
  readonly body: string;
  /** The text after the clause's keyword to the end of the scope. */
  readonly rest: string;
}

/** The clauses of one scope, a brace and what is in it being part of the clause it stands in. */
function clausesOf(text: string): readonly Clause[] {
  let masked = text;
  for (let index = masked.indexOf('{'); index >= 0; index = masked.indexOf('{', index + 1)) {
    const end = closing(masked, index);
    masked = `${masked.slice(0, index)}{${' '.repeat(end - index - 1)}${masked.slice(end)}`;
    index = end;
  }
  const starts = [...masked.matchAll(CLAUSE)];
  return starts.map((start, position) => {
    const from = start.index + start[0].length;
    return { keyword: start[0], body: text.slice(from, starts[position + 1]?.index ?? text.length).trim(), rest: text.slice(from) };
  });
}

/** What follows a binding up to the first point where its node is chosen, counted, returned or read further from. */
const beforeItIsUsed = (rest: string): string => rest.split(/\b(?:RETURN|(?<!STARTS |ENDS )WITH|ORDER BY|LIMIT|CALL|UNWIND|MATCH|UNION)\b|\bcount\(|\bcollect\(|\}/)[0] ?? '';

const refusal = (name: string, label: string): string => `NOT ${name}:\`${label}\``;

function checkPattern(clause: Clause, known: Set<string>, label: string, found: string[]): void {
  const pattern = clause.body;
  const until = beforeItIsUsed(clause.rest);
  if (/\(\s*\)/.test(pattern.replaceAll(/\w+\(\)/g, ''))) found.push('a node with no name');
  const path = /^(\w+) = /.exec(pattern)?.[1];
  if (/\*\d*\.\./.test(pattern) && !until.includes(`all(x IN nodes(${path}) WHERE ${refusal('x', label)}`)) found.push('the nodes inside a path of several relationships');
  for (const [, name = ''] of pattern.matchAll(/\((\w+)(?=[:){ ])/g)) {
    if (known.has(name)) continue;
    if (!until.includes(refusal(name, label))) found.push(name);
    known.add(name);
  }
}

/** A pattern tested for and not bound can take in only nodes that are refused already. */
function checkTested(body: string, known: ReadonlySet<string>, found: string[]): void {
  for (const match of body.matchAll(/EXISTS \{|COUNT \{|COLLECT \{/g)) {
    const open = match.index + match[0].length - 1;
    const inside = body.slice(open + 1, closing(body, open));
    if (/\(\s*\)/.test(inside)) found.push('a node with no name');
    for (const [, name = ''] of inside.matchAll(/\((\w+)(?=[:){ ])/g)) if (!known.has(name)) found.push(name);
  }
}

/** Walks one scope and answers the names it returns. A subquery sees only the names its first `WITH` takes in. */
function walk(text: string, outer: ReadonlySet<string>, subquery: boolean, label: string, found: string[]): ReadonlySet<string> {
  let known = new Set<string>();
  let first = true;
  const returned = new Set<string>();
  for (const clause of clausesOf(text)) {
    const imports = subquery && first && clause.keyword === 'WITH';
    first = false;
    if (clause.keyword.startsWith('UNION')) {
      known = new Set();
      first = true;
    } else if (clause.keyword === 'MATCH' || clause.keyword === 'OPTIONAL MATCH') {
      checkPattern(clause, known, label, found);
    } else if (clause.keyword === 'WHERE' || clause.keyword === 'USING') {
      if (/\)\s*<?-\[/.test(clause.body.replaceAll(/(?:EXISTS|COUNT|COLLECT) \{[^}]*\}/g, ''))) found.push('a pattern outside a match');
      checkTested(clause.body, known, found);
    } else if (clause.keyword === 'CALL') {
      const open = clause.rest.indexOf('{');
      if (open >= 0 && clause.rest.slice(0, open).trim() === '') for (const name of walk(clause.rest.slice(open + 1, closing(clause.rest, open)), known, true, label, found)) known.add(name);
    } else if (clause.keyword === 'UNWIND') {
      const name = / AS (\w+)$/.exec(clause.body)?.[1];
      if (name !== undefined) known.add(name);
    } else if (clause.keyword === 'WITH' || clause.keyword === 'RETURN') {
      const kept = new Set<string>();
      for (const item of itemsOf(clause.body)) {
        const alias = / AS (\w+)$/.exec(item)?.[1];
        if (alias !== undefined) kept.add(alias);
        else if (NAME.test(item) && (imports ? outer : known).has(item)) kept.add(item);
      }
      if (clause.keyword === 'RETURN') for (const name of kept) returned.add(name);
      else known = kept;
    }
  }
  return returned;
}

/** How many refusals of a label a statement holds: a case pins it, so that taking out even one that repeats another is seen. */
export const refusalsOf = (cypher: string, label: string): number => cypher.match(new RegExp(`NOT \\w+:\`${label}\``, 'g'))?.length ?? 0;

/** The one read of a statement that looks at hidden nodes: the supports of a derived pair, with the line that lets their paths through only when none passes a node with a hidden label. */
const SUPPORT_CHECK = /^CALL \{ WITH a, b CALL \{ WITH a, b MATCH [^\n]+ LIMIT \$limit \+ 1 \} CALL \{ WITH [abm0-9, ]+ OPTIONAL MATCH [^\n]+ LIMIT 1 \} RETURN count\(\*\) AS tuples, collect\(p\) AS paths \}\nWITH paths WHERE tuples <= \$limit AND size\(paths\) = tuples AND none\(p IN paths WHERE any\(n IN nodes\(p\) WHERE n:`[^\n]+\n/m;

export const withoutSupportCheck = (cypher: string): string => cypher.replace(SUPPORT_CHECK, '');
