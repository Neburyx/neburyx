import { execFile } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureFolder } from './database.js';

const moduleOf = (path: string): string => JSON.stringify(new URL(path, import.meta.url).href);

export interface Run {
  readonly code: unknown;
  readonly stdout: string;
  readonly stderr: string;
}

let entry: string | undefined;

// the image's entry point gives the built command line the sealing code, and this file does the same
function commandLine(): string {
  if (entry === undefined) {
    entry = join(fixtureFolder({}), 'entry.mjs');
    writeFileSync(
      entry,
      `import { registerProfileExtension } from ${moduleOf('../../dist/profile/extension.js')};
registerProfileExtension({ load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => (await import(${moduleOf('../../../../ee/audit/dist/index.js')})).createAuditSealExtension() });
await import(${moduleOf('../../dist/cli.js')});`,
    );
  }
  return entry;
}

/** Runs `neburyx verify-audit` as the built command line does. The test removes the fixture folders when it is done. */
export function verifyAudit(databaseUrl: string | undefined, ...args: string[]): Promise<Run> {
  const env: Record<string, string> = { PATH: process.env['PATH'] ?? '', ...(databaseUrl === undefined ? {} : { DATABASE_URL: databaseUrl }) };
  return new Promise((resolve) => {
    execFile(process.execPath, [commandLine(), 'verify-audit', ...args], { env }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
}
