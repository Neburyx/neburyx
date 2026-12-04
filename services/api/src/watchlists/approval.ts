import { LineCounter, parseDocument } from 'yaml';
import { z } from 'zod';
import { WatchlistError } from './error.js';
import { APPROVAL_FILE_NAME, MAX_APPROVED_LISTS } from './limits.js';

const SHA256_HEX = /^[0-9a-f]{64}$/;

const approvalSchema = z.strictObject({
  lists: z.array(z.strictObject({ file: z.string().min(1), sha256: z.string().regex(SHA256_HEX) })),
});

export interface ApprovedEntry {
  readonly file: string;
  readonly sha256: string;
}

const hasPathParts = (name: string): boolean => /[\\/]/.test(name) || name === '..' || name === '.' || name.includes('\0');

function refuse(code: 'invalid-approval' | 'invalid-file-name' | 'duplicate-approval' | 'too-many-lists', sentence: string): never {
  throw new WatchlistError(code, `${APPROVAL_FILE_NAME} ${sentence}`);
}

/** Reads the operator's approval file: the lists the deployment may use, each by file name and SHA-256. */
export function parseApproval(text: string): readonly ApprovedEntry[] {
  const lines = new LineCounter();
  const document = parseDocument(text, { lineCounter: lines, uniqueKeys: true });
  const syntax = document.errors[0];
  if (syntax !== undefined) refuse('invalid-approval', `is not valid YAML (line ${syntax.linePos?.[0].line ?? 1})`);
  let data: unknown;
  try {
    data = document.toJS({ maxAliasCount: 0 });
  } catch {
    refuse('invalid-approval', 'cannot be processed (aliases are not allowed)');
  }
  const parsed = approvalSchema.safeParse(data);
  if (!parsed.success) {
    const index = parsed.error.issues.map((issue) => issue.path).find((path) => path[0] === 'lists' && typeof path[1] === 'number')?.[1];
    refuse('invalid-approval', index === undefined ? 'must hold a `lists` list of entries, each with a `file` and a lowercase hex `sha256` of 64 characters' : `entry ${Number(index) + 1} must have a \`file\` and a lowercase hex \`sha256\` of 64 characters, and nothing else`);
  }
  const entries = parsed.data.lists;
  if (entries.length > MAX_APPROVED_LISTS) refuse('too-many-lists', `names ${entries.length} lists; at most ${MAX_APPROVED_LISTS} are allowed`);
  const seen = new Set<string>();
  entries.forEach((entry, position) => {
    if (hasPathParts(entry.file)) refuse('invalid-file-name', `entry ${position + 1} names a file with a path separator or a dot part; name a file in the folder`);
    if (seen.has(entry.file)) refuse('duplicate-approval', `entry ${position + 1} repeats a file already named`);
    seen.add(entry.file);
  });
  return entries;
}
