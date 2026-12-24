import { readImports, type ImportRef } from './imports.js';
import { isInside, resolveRelative } from './resolve.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

interface AiPackage {
  readonly folder: string;
  readonly allowed: readonly string[];
}

/** The AI packages reach the core only through the gate client, so what they may import is a short list: their own files, Node built-ins and these packages. */
const AI_PACKAGES: readonly AiPackage[] = [
  { folder: 'ee/ai-runtime', allowed: ['@neburyx/contracts', '@neburyx/ee-audit', '@neburyx-kit/contracts', '@neburyx-kit/llm-providers', '@neburyx-kit/llm-runtime'] },
  { folder: 'ee/ask', allowed: ['@neburyx/contracts', '@neburyx/ee-ai-runtime', '@neburyx/ee-assistant-agent', '@neburyx/ee-audit', '@neburyx-kit/contracts', '@neburyx-kit/grounded-answers', '@neburyx-kit/llm-runtime', 'pg', 'zod'] },
  {
    folder: 'ee/assistant-agent',
    allowed: ['@neburyx/contracts', '@neburyx/ee-ai-runtime', '@neburyx-kit/agent-kit', '@neburyx-kit/contracts', '@neburyx-kit/llm-providers', '@neburyx-kit/llm-runtime', 'deepagents', 'langchain', '@langchain/anthropic', '@langchain/core', '@langchain/openai', 'zod'],
  },
];

/** A file outside the folders that a file of a nested entry may import, and whether only its types. */
interface Seam {
  readonly path: string;
  readonly typesOnly: boolean;
}

/**
 * A group of folders inside a package with a narrower list of packages: the folders directly under `parent` whose names start with `prefix`. The most specific entry that holds a file decides its packages; a relative import that leaves the
 * group reaches only the seams.
 */
interface NestedEntry {
  readonly parent: string;
  readonly prefix: string;
  readonly allowed: readonly string[];
  readonly seams: readonly Seam[];
}

/** The agent's folders: no model, no provider, no agent framework, no driver and no path into the API; the plan reads only through the host dispatch. */
const NESTED_ENTRIES: readonly NestedEntry[] = [
  {
    parent: 'ee/ask/src',
    prefix: 'agent',
    allowed: ['@neburyx/contracts', '@neburyx/ee-assistant-agent', '@neburyx/ee-audit', 'pg', 'zod'],
    seams: [
      { path: 'ee/ask/src/assistant/thread-store', typesOnly: true },
      { path: 'ee/ask/src/assistant/analysis-input', typesOnly: false },
      { path: 'ee/ask/src/assistant/projection', typesOnly: false },
      { path: 'ee/ask/src/assistant/thread-delivery', typesOnly: false },
    ],
  },
];

/** The folder of the entry that holds the file, matched on a directory boundary; undefined when the entry holds no such folder. */
function nestedFolderOf(entry: NestedEntry, path: string): string | undefined {
  if (!path.startsWith(`${entry.parent}/`)) return undefined;
  const segments = path.slice(entry.parent.length + 1).split('/');
  const [name] = segments;
  return segments.length > 1 && name !== undefined && name.startsWith(entry.prefix) ? `${entry.parent}/${name}` : undefined;
}

const isTypeOnly = (ref: ImportRef): boolean => ref.form === 'type';

export const AI_IMPORT_SCAN_ROOTS: readonly string[] = ['ee'];

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

const isProduction = (path: string): boolean => !TEST_FILE.test(path) && !path.split('/').includes('testing');

function packageNameOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

function reasonFor(owner: AiPackage, nested: NestedEntry | undefined, file: string, ref: ImportRef): string | undefined {
  const { specifier } = ref;
  if (specifier.startsWith('.')) {
    const resolved = resolveRelative(file, specifier);
    if (resolved === undefined || !isInside(resolved.path, `${owner.folder}/src`)) return `${owner.folder} imports only its own files`;
    // a file's own path, or the index of a folder: a sibling file that only shares the prefix is not a folder of the group
    if (nested === undefined || nestedFolderOf(nested, resolved.kind === 'index' ? `${resolved.path}/index` : resolved.path) !== undefined) return undefined;
    const seam = nested.seams.find((candidate) => isInside(resolved.path, candidate.path));
    if (seam !== undefined && (!seam.typesOnly || isTypeOnly(ref))) return undefined;
    return `the folders ${nested.parent}/${nested.prefix}* import only their own files and ${nested.seams.map((candidate) => `${candidate.path}${candidate.typesOnly ? ' (types only)' : ''}`).join(', ')}`;
  }
  if (specifier.startsWith('node:')) return undefined;
  const allowed = nested?.allowed ?? owner.allowed;
  const where = nested === undefined ? owner.folder : `the folders ${nested.parent}/${nested.prefix}*`;
  return allowed.includes(packageNameOf(specifier)) ? undefined : `${where} may import only ${allowed.join(', ')} and Node built-ins`;
}

export function checkAiImports(files: readonly SourceFile[], read: typeof readImports = readImports): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    const owner = AI_PACKAGES.find((candidate) => isInside(file.path, `${candidate.folder}/src`));
    if (owner === undefined || !isProduction(file.path)) continue;
    const nested = NESTED_ENTRIES.find((entry) => nestedFolderOf(entry, file.path) !== undefined);
    for (const ref of read(file.path, file.text)) {
      const reason = reasonFor(owner, nested, file.path, ref);
      if (reason !== undefined) violations.push({ rule: 'ai-imports', file: file.path, line: ref.line, specifier: ref.specifier, reason });
    }
  }
  return violations;
}
