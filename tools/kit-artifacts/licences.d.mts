export interface Exception {
  readonly name: string;
  readonly version: string;
  readonly licence: string;
  readonly via: string;
}
export interface PackageLicence {
  readonly name: string;
  readonly version: string;
  readonly licence: string;
}
export interface RequiredNotice {
  readonly name: string;
  readonly version: string;
  readonly licence: string | undefined;
}
export const ALLOWED: readonly string[];
export const GRAPHOLOGY: readonly string[];
export function isAllowed(expression: string): boolean;
export function parseExceptions(text: string): { readonly entries: readonly Exception[]; readonly problems: readonly string[] };
export function packagesOf(tree: Readonly<Record<string, readonly { readonly name: string; readonly versions: readonly string[] }[]>>): PackageLicence[];
export function licenceProblems(packages: readonly PackageLicence[], exceptions: readonly Exception[]): string[];
export function chainsOf(output: string, id: string): string[];
export function pathProblems(exceptions: readonly Exception[], chains: ReadonlyMap<string, readonly string[]>): string[];
export function tarballProblems(root: string): string[];
export function libraryVersions(root: string): PackageLicence[];
export function requiredNotices(libraries: readonly PackageLicence[], packages: readonly PackageLicence[], exceptions: readonly Exception[]): RequiredNotice[];
export function graphologyProblems(packages: readonly { name: string }[]): string[];
export function noticesProblems(noticesText: string, noticeText: string, required: readonly RequiredNotice[]): string[];
export function run(root: string, write: (text: string) => void): number;
