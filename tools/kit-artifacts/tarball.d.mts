export function readTarballFiles(bytes: Buffer): Map<string, Buffer> | undefined;
export function readManifest(files: Map<string, Buffer> | undefined): { readonly name?: unknown; readonly version?: unknown; readonly license?: unknown } | undefined;
