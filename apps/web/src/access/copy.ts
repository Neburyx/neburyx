/** The two lines said in place of something made earlier that may not be shown now. */
export const ACCESS_CHANGED_LINE = 'Your access changed since this answer was made, so it is not shown.';
export const UNCHECKED_LINE = 'This answer could not be checked, so it is not shown.';
export const HELD_TRY_AGAIN = 'Try again';
export const LEFT_OUT_LINE = 'Part of this answer is left out because it cannot be checked.';
export const CLEARED_LINE = 'Your access changed since this was prepared, so it is cleared.';
/** Said once for a source, in the place of its rows of a list. */
export const heldSourceLine = (name: string | undefined, line: string): string => (name === undefined || name === '' ? line : `${name} · ${line}`);
export const HELD_RETRY = 'Retry';
