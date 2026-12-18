export const ENTRY_PAGE: string;
export function releaseMark(version: string): string;
export function entriesOf(tar: Buffer): Generator<{ readonly name: string; readonly type: string; readonly body: Buffer }>;
export function entryPageOf(layers: readonly Buffer[]): Buffer | undefined;
export function releaseProblems(folder: string, version: string): string[];
export function marksOf(html: string): { readonly content: string; readonly inHead: boolean }[];
