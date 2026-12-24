import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Manifest {
  readonly name: string;
  readonly exports?: Readonly<Record<string, { readonly default?: string }>>;
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Every workspace package that is loaded as built output, loaded from its source instead, so that a mutant of it takes effect without a build. The unchanged run uses the same, so what differs
 * between two runs is the mutant and nothing else.
 */
export function sourceAliasesOf(repository: string): { readonly find: RegExp; readonly replacement: string }[] {
  return ['ee', 'packages'].flatMap((folder) => {
    if (!existsSync(join(repository, folder))) return [];
    return readdirSync(join(repository, folder)).flatMap((name) => {
      const root = join(repository, folder, name);
      if (!existsSync(join(root, 'package.json'))) return [];
      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest;
      return Object.entries(manifest.exports ?? {}).flatMap(([subpath, target]) => {
        const built = target.default;
        if (built === undefined || !built.startsWith('./dist/')) return [];
        const source = join(root, built.replace('./dist/', 'src/').replace(/\.js$/, '.ts'));
        if (!existsSync(source)) throw new Error(`${manifest.name}${subpath.slice(1)} has no source at ${source}`);
        return [{ find: new RegExp(`^${literal(manifest.name + subpath.slice(1))}$`), replacement: source }];
      });
    });
  });
}
