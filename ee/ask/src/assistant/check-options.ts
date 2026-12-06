import { DEFAULT_SCOPE_WORDS, type CheckedTextOptions } from '@neburyx-kit/grounded-answers';

/**
 * The rules of the checks the Assistant's tool turn opts in to: a figure is stated only within the scope it was counted over, and a comparison of two values holds only on the values sent and their order. The library's words of
 * scope, and `between` for the count of the relationships between two elements, which a sentence states between the two it names. The answer from the view, the case summary and Ask do not opt in.
 */
export const ASSISTANT_CHECKS: CheckedTextOptions = { scopeWords: { ...DEFAULT_SCOPE_WORDS, byScope: { ...DEFAULT_SCOPE_WORDS.byScope, members: [...(DEFAULT_SCOPE_WORDS.byScope.members ?? []), 'between'] } }, comparisons: true };
