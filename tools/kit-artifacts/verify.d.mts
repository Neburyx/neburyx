export const PACKAGES: readonly string[];
export const DIRECT: readonly string[];
export function verifyArtifacts(root: string, options?: { readonly lockfile?: boolean }): { readonly problems: readonly string[]; readonly lines: readonly string[] };
export function run(root: string, write: (text: string) => void, options?: { readonly lockfile?: boolean }): number;
