import { loadTree } from '../architecture/tree.js';
import { ALLOWLIST, type AllowlistEntry } from './allowlist.js';
import { readIdentifiers } from './packs.js';
import { findIdentifierLiterals, indexByName } from './scan.js';
import type { WordViolation } from './violations.js';

export const DOMAIN_WORD_SCAN_ROOTS: readonly string[] = ['services/api', 'apps/web', 'packages/contracts', 'ee/ask', 'ee/audit', 'ee/auth', 'ee/evidence', 'ee/policy'];

/** Every pack identifier that the scanned code holds as a string literal, with no word allowed: the one pass over the tree that the checks below filter. */
export function scanDomainWords(root: string): WordViolation[] {
  const byName = indexByName(readIdentifiers(root));
  return loadTree(root, { include: DOMAIN_WORD_SCAN_ROOTS }).flatMap((file) => findIdentifierLiterals(file, byName));
}

export function withoutAllowedWords(violations: readonly WordViolation[], allowlist: readonly AllowlistEntry[]): WordViolation[] {
  return violations.filter((violation) => !allowlist.some((entry) => allows(entry, violation)));
}

const allows = (entry: AllowlistEntry, violation: WordViolation): boolean => entry.word === violation.word && (entry.paths?.includes(violation.file) ?? true);

/** The entries, and the files of a scoped entry, that no violation needs: each as the word, followed by the file when the entry names files. */
export function unusedAllowances(violations: readonly WordViolation[], allowlist: readonly AllowlistEntry[]): string[] {
  return allowlist.flatMap((entry) => {
    const places: { readonly entry: AllowlistEntry; readonly label: string }[] =
      entry.paths === undefined ? [{ entry, label: entry.word }] : entry.paths.map((path) => ({ entry: { ...entry, paths: [path] }, label: `${entry.word} in ${path}` }));
    return places.filter((place) => !violations.some((violation) => allows(place.entry, violation))).map((place) => place.label);
  });
}

export function checkDomainWords(root: string, allowlist: readonly AllowlistEntry[] = ALLOWLIST): WordViolation[] {
  return withoutAllowedWords(scanDomainWords(root), allowlist);
}
