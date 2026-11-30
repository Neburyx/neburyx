/** The keys one list has that the other lacks, each way. */
export function difference(actual: readonly string[], expected: readonly string[]): { readonly missing: readonly string[]; readonly extra: readonly string[] } {
  const have = new Set(actual);
  const want = new Set(expected);
  return { missing: expected.filter((key) => !have.has(key)), extra: actual.filter((key) => !want.has(key)) };
}

const repeated = (keys: readonly string[]): readonly string[] => [...new Set(keys.filter((key, at) => keys.indexOf(key) !== at))];

/**
 * Fails unless the two lists hold the same keys, each once, as many in one as in the other, naming each missing, extra and repeated key; `ordered` also holds them to one
 * order. A key listed twice is a row drawn twice, so it fails even when the expected list repeats it.
 */
export function expectSameKeys(actual: readonly string[], expected: readonly string[], what: string, ordered = false): void {
  const twice = repeated(actual);
  if (twice.length > 0) throw new Error(`${what}: listed more than once [${twice.join(', ')}]`);
  if (repeated(expected).length > 0) throw new Error(`${what}: the expected list repeats [${repeated(expected).join(', ')}]`);
  const { missing, extra } = difference(actual, expected);
  if (missing.length > 0 || extra.length > 0) throw new Error(`${what}: missing [${missing.join(', ')}]; extra [${extra.join(', ')}]`);
  if (actual.length !== expected.length) throw new Error(`${what}: ${actual.length} keys, expected ${expected.length}`);
  if (ordered && actual.some((key, at) => key !== expected[at])) throw new Error(`${what}: the same keys in another order`);
}

/** A count as the page writes it, standing alone: "1 shown" does not match "11 shown" or "1,001 shown". */
export const countPattern = (count: number, after: string): RegExp => new RegExp(`(?<![\\d,])${count.toLocaleString('en-US')} ${after}`);
