import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { AGENT_TESTING_SCAN_ROOTS, checkAgentTestingEntry } from './agent-testing-entry.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const check = (path: string, text: string) => checkAgentTestingEntry([{ path, text }]).map((violation) => `${violation.file}:${violation.line} ${violation.specifier}`);
const ENTRY = "import { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';";

describe('the testing entry of the assistant agent package', () => {
  it('refuses an import of the entry in a production file outside the package, the one next to the test-support folder among them', () => {
    expect(check('ee/ask/src/assistant/agent-turn.ts', ENTRY)).toEqual(['ee/ask/src/assistant/agent-turn.ts:1 @neburyx/ee-assistant-agent/testing']);
    expect(check('ee/ask/src/testing.ts', ENTRY)).toEqual(['ee/ask/src/testing.ts:1 @neburyx/ee-assistant-agent/testing']);
    expect(check('ee/ask/src/testing-rig.ts', ENTRY)).toHaveLength(1);
    expect(check('services/api/src/start.ts', ENTRY)).toHaveLength(1);
  });

  it('refuses a re-export, a type import, a dynamic import and an escaped name of the entry', () => {
    expect(check('ee/ask/src/a.ts', "export { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';")).toHaveLength(1);
    expect(check('ee/ask/src/a.ts', "export * from '@neburyx/ee-assistant-agent/testing';")).toHaveLength(1);
    expect(check('ee/ask/src/a.ts', "import type { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/testing';")).toHaveLength(1);
    expect(check('ee/ask/src/a.ts', `const m = await ${'import'}('@neburyx/ee-assistant-agent/testing');`)).toHaveLength(1);
    expect(check('ee/ask/src/a.ts', "import { analysisRunnerForTest } from '@neburyx/ee-assistant-agent/t\\x65sting';")).toHaveLength(1);
  });

  it('allows the entry in test files and in the test-support folders', () => {
    expect(check('ee/ask/src/assistant/analysis-cancel.test.ts', ENTRY)).toEqual([]);
    expect(check('ee/ask/src/testing/analysis-rig.ts', ENTRY)).toEqual([]);
    expect(check('services/api/src/testing/assistant.ts', ENTRY)).toEqual([]);
    expect(check('tools/ask-safety-suite/src/analysis-overlap.test.ts', ENTRY)).toEqual([]);
  });

  it('refuses the testing module in a production module of the package, as an import or as a re-export of the main entry, and allows it in a test file there', () => {
    expect(check('ee/assistant-agent/src/host-dispatch.ts', "import { analysisRunnerForTest as run } from './testing.js';")).toEqual(['ee/assistant-agent/src/host-dispatch.ts:1 analysisRunnerForTest', 'ee/assistant-agent/src/host-dispatch.ts:1 ./testing.js']);
    expect(check('ee/assistant-agent/src/host-dispatch.ts', "import * as t from './testing.js';")).toEqual(['ee/assistant-agent/src/host-dispatch.ts:1 ./testing.js']);
    expect(check('ee/assistant-agent/src/index.ts', "export * from './testing.js';")).toEqual(['ee/assistant-agent/src/index.ts:1 ./testing.js']);
    expect(check('ee/assistant-agent/src/index.ts', "export * from './testing';")).toEqual(['ee/assistant-agent/src/index.ts:1 ./testing']);
    expect(check('ee/assistant-agent/src/starter-analysis.test.ts', "import { analysisRunnerForTest } from './testing.js';")).toEqual([]);
    expect(check('ee/assistant-agent/src/testing/host-rig.ts', "import { analysisRunnerForTest } from '../testing.js';")).toEqual([]);
    expect(check('ee/assistant-agent/src/host-dispatch.ts', "import { hostRig } from './testing/host-rig.js';")).toEqual([]);
  });

  it('refuses the helper written anywhere in the package but its testing module', () => {
    const helper = 'export function analysisRunnerForTest() {}';
    expect(check('ee/assistant-agent/src/starter-analysis.ts', helper)).toEqual(['ee/assistant-agent/src/starter-analysis.ts:1 analysisRunnerForTest']);
    expect(check('ee/assistant-agent/src/testing.ts', `import { buildAnalysisRunner } from './starter-analysis.js';\n${helper}`)).toEqual([]);
  });

  it('refuses the runner builder named in a production file but the analysis module and the testing module', () => {
    const use = "import { buildAnalysisRunner } from './starter-analysis.js';";
    expect(check('ee/assistant-agent/src/host-dispatch.ts', use)).toEqual(['ee/assistant-agent/src/host-dispatch.ts:1 buildAnalysisRunner']);
    expect(check('ee/ask/src/assistant/agent-turn.ts', "import { buildAnalysisRunner } from '@neburyx/ee-assistant-agent';")).toEqual(['ee/ask/src/assistant/agent-turn.ts:1 buildAnalysisRunner']);
    expect(check('ee/assistant-agent/src/starter-analysis.ts', 'export const buildAnalysisRunner = () => {};')).toEqual([]);
    expect(check('ee/assistant-agent/src/testing.ts', use)).toEqual([]);
    expect(check('ee/ask/src/assistant/agent-turn.test.ts', use)).toEqual([]);
  });

  it('passes on the real tree', () => {
    const real = loadTree(repoRoot, { include: AGENT_TESTING_SCAN_ROOTS });
    expect(real.map((file) => file.path)).toEqual(expect.arrayContaining(['ee/assistant-agent/src/testing.ts', 'ee/ask/src/testing/analysis-rig.ts']));
    expect(formatViolations(checkAgentTestingEntry(real))).toBe('');
  }, 30_000);
});
