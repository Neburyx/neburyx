export interface Dependency {
  specifier: string;
  version: string;
}
export interface ParsedLockfile {
  readonly importers: ReadonlyMap<string, { readonly dependencies: ReadonlyMap<string, Dependency>; readonly devDependencies: ReadonlyMap<string, Dependency>; readonly optionalDependencies: ReadonlyMap<string, Dependency> }>;
  readonly snapshots: ReadonlyMap<string, { readonly dependencies: ReadonlyMap<string, Dependency>; readonly optionalDependencies: ReadonlyMap<string, Dependency> }>;
}
export function parseLockfile(text: string): ParsedLockfile;
export function checkResolutions(lockText: string, listedFiles: readonly string[]): string[];
export function kitClosure(lockText: string, importerPath: string): Map<string, string>;
export function checkCheckout(root: string): string[];
