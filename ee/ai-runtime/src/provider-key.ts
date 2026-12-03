import { readFile, stat } from 'node:fs/promises';
import { parseKeyText } from './key-file.js';
import type { ProviderConfiguration } from './provider-configuration.js';

const GROUP_AND_OTHER_BITS = 0o077;

/** The key, read from its reference now, or undefined when it cannot be read; the reason is never kept, since it could name a path. */
export async function readProviderKey(configuration: Pick<ProviderConfiguration, 'key'>, env: Readonly<Record<string, string | undefined>>): Promise<string | undefined> {
  const reference = configuration.key;
  let text: string | undefined;
  if (reference.kind === 'env') {
    text = env[reference.name];
  } else {
    try {
      const found = await stat(reference.path);
      if (!found.isFile() || found.size === 0 || (found.mode & GROUP_AND_OTHER_BITS) !== 0) return undefined;
      const parsed = parseKeyText(await readFile(reference.path, 'utf8'));
      return parsed.ok ? parsed.key : undefined;
    } catch {
      return undefined;
    }
  }
  const key = text?.trim();
  return key === undefined || key === '' ? undefined : key;
}
