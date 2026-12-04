export const DIRECT_PACKAGES: readonly string[];
export function installedVersions(): Record<string, string>;
export function reportLine(versions?: Record<string, string>): string;
export function packageFolder(name: string): string;
