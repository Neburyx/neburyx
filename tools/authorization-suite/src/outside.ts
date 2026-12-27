export const OUTSIDE = '[outside-a-test] ';
/** Written once everything that failed outside a test has been said: without it, silence says nothing. */
export const OUTSIDE_SAID = '[outside-a-test-said]';
export const APPLIED = '[mutant-applied] ';

/**
 * What is kept of the output of a run: its end, for a person to read, and every line that marks something, wherever it stood, since a run may print any amount after it.
 * A line is put together for each stream by itself, so that the other stream cannot cut it.
 */
export function outputOfRun(endKept = 200_000) {
  const marks = [OUTSIDE, OUTSIDE_SAID, APPLIED];
  const marked: string[] = [];
  const rests: (() => void)[] = [];
  let end = '';
  const take = (line: string) => {
    if (marks.some((mark) => line.startsWith(mark))) marked.push(line);
  };
  return {
    stream(): (chunk: string) => void {
      let rest = '';
      rests.push(() => take(rest));
      return (chunk) => {
        end = (end + chunk).slice(-endKept);
        const lines = (rest + chunk).split('\n');
        rest = lines.pop() ?? '';
        lines.forEach(take);
      };
    },
    closed(): { readonly end: string; readonly marked: readonly string[] } {
      for (const finish of rests) finish();
      return { end, marked };
    },
  };
}
