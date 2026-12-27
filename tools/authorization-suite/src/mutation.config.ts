import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin, ViteUserConfig } from 'vitest/config';
import { z } from 'zod';
import { sourceAliasesOf } from './aliases.ts';
import { edited } from './edit.ts';
import { APPLIED } from './outside.ts';
import type { Mutant } from './types.ts';

const mutantSchema = z.object({ id: z.string(), edits: z.array(z.object({ file: z.string(), find: z.string(), replace: z.string() })) });

// The configuration of one run of the named cases, mutated or not. The runner names the repository and, for a mutated run, the mutant.

/** Changes the text of the files a mutant names as the runner loads them; no file on disk is written. */
function mutation(repository: string, mutant: Pick<Mutant, 'id' | 'edits'>): Plugin {
  return {
    name: 'mutation',
    enforce: 'pre',
    transform(code, id) {
      const [path] = id.split('?');
      const edits = mutant.edits.filter((edit) => join(repository, edit.file) === path);
      const [first] = edits;
      if (first === undefined) return undefined;
      const changed = edited(code, edits, mutant.id);
      process.stdout.write(`\n${APPLIED}${first.file}\n`);
      return { code: changed, map: null };
    },
  };
}

const named = process.env['NBX_MUTATION_REPOSITORY'];
if (named === undefined) throw new Error('NBX_MUTATION_REPOSITORY is not set: start a run with the runner');
const repository = realpathSync(named);
const mutant = process.env['NBX_MUTANT'];

export default {
  plugins: mutant === undefined ? [] : [mutation(repository, mutantSchema.parse(JSON.parse(mutant)))],
  resolve: { alias: sourceAliasesOf(repository) },
  test: {
    include: ['src/**/*.test.ts'],
    // the module cache is not keyed by the mutant: left on, one mutant's code is served to the next run
    fsModuleCache: false,
    // a mutated run must write nothing: not a missing snapshot, and not over one though the caller's environment asks
    update: 'none',
    // a shortened message can hide the internal error a case was answered with
    chaiConfig: { truncateThreshold: 0 },
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 240_000,
  },
} satisfies ViteUserConfig;
