import type { Edit } from './types.ts';

/**
 * The text of one file with its edits made. Throws unless the text each edit looks for is there exactly once in the file as it is, and no two touch: a change that no longer matches is never a
 * change made, also when what another edit puts in would match it.
 */
export function edited(code: string, edits: readonly Edit[], mutant: string): string {
  const places = edits.map((edit) => {
    const parts = code.split(edit.find);
    if (edit.find === '' || parts.length !== 2) throw new Error(`mutant ${mutant}: the text is in ${edit.file} ${edit.find === '' ? 'as an empty string' : `${parts.length - 1} times`}, not once`);
    if (edit.replace === edit.find) throw new Error(`mutant ${mutant}: the replacement in ${edit.file} is the text it replaces`);
    return { from: parts[0]?.length ?? 0, edit };
  });
  places.sort((a, b) => b.from - a.from);
  return places.reduce((changed, { from, edit }, index) => {
    const later = places[index - 1];
    if (later !== undefined && from + edit.find.length > later.from) throw new Error(`mutant ${mutant}: two edits of ${edit.file} change the same text`);
    return changed.slice(0, from) + edit.replace + changed.slice(from + edit.find.length);
  }, code);
}
