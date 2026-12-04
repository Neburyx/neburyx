import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { recordMismatches } from '@neburyx-kit/agent-kit/testing';

const here = createRequire(import.meta.url);
const recordPath = fileURLToPath(new URL('../tool-guard-versions.json', import.meta.url));

/** The version of a package as installed: the direct dependencies from this package, the peers deepagents resolves through deepagents itself. */
function installedVersion(name: string, direct: boolean): string {
  const from = direct ? here : createRequire(here.resolve('deepagents/package.json'));
  return (from(`${name}/package.json`) as { version: string }).version;
}

const DIRECT = ['deepagents', 'langchain', '@langchain/core', '@langchain/anthropic', '@langchain/openai'];
const PEERS = ['@langchain/langgraph', '@langchain/langgraph-checkpoint', '@langchain/langgraph-sdk', 'langsmith'];

describe('the record of the versions the allowlist suite was run against', () => {
  it('names the package and both versions of a hand-edited record that does not match what is installed', () => {
    expect(recordMismatches({ deepagents: '1.2.3' }, { deepagents: '1.17.0' })).toEqual(["deepagents: recorded 1.2.3, installed 1.17.0; run the guard's update mode so that the allowlist suite is run against the new version"]);
    expect(recordMismatches({}, { langsmith: '0.13.1' })[0]).toContain('recorded nothing');
  });

  it.skipIf(process.env['NBX_UPDATE_TOOL_GUARD'] === '1')('matches the installed versions of the guarded packages and of the peers deepagents resolves through', () => {
    const record = (JSON.parse(readFileSync(recordPath, 'utf8')) as { versions: Record<string, string> }).versions;
    const installed = Object.fromEntries([...DIRECT.map((name) => [name, installedVersion(name, true)]), ...PEERS.map((name) => [name, installedVersion(name, false)])]);
    expect(recordMismatches(record, installed)).toEqual([]);
  });
});
