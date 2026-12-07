import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { AI_IMPORT_SCAN_ROOTS, checkAiImports } from './ai-imports.js';
import { loadTree } from './tree.js';
import { formatViolations } from './violations.js';

const fixtures = join(repoRoot, 'tools', 'workspace-checks', 'fixtures', 'architecture');
const fixture = (name: string) => checkAiImports(loadTree(join(fixtures, name), { include: AI_IMPORT_SCAN_ROOTS }));

describe('the imports of the AI packages', () => {
  it('reports an import of the Neo4j driver in the runtime package, with the file, the line and the import', () => {
    expect(fixture('ai-runtime-imports-driver')).toMatchObject([{ rule: 'ai-imports', file: 'ee/ai-runtime/src/reader.ts', line: 1, specifier: 'neo4j-driver' }]);
  });

  it('reports an import of a path into services/api in the Ask package', () => {
    expect(fixture('ai-ask-imports-api')).toMatchObject([{ rule: 'ai-imports', file: 'ee/ask/src/reader.ts', line: 1, specifier: '../../../services/api/src/gate/gate.js' }]);
  });

  it('accepts own files, Node built-ins and the allowed packages, and skips a test file', () => {
    expect(fixture('ai-clean')).toEqual([]);
  });

  it('refuses pg in the runtime package, which the Ask package may import for its run stores', () => {
    const runtime = checkAiImports([{ path: 'ee/ai-runtime/src/a.ts', text: "import pg from 'pg';" }]);
    const ask = checkAiImports([{ path: 'ee/ask/src/a.ts', text: "import pg from 'pg';" }]);
    expect(runtime.map((violation) => violation.specifier)).toEqual(['pg']);
    expect(ask).toEqual([]);
  });

  it('allows deepagents and the LangChain packages in the assistant agent package only', () => {
    const imports = "import { createDeepAgent } from 'deepagents';\nimport { tool } from 'langchain';\nimport { ChatAnthropic } from '@langchain/anthropic';";
    expect(checkAiImports([{ path: 'ee/assistant-agent/src/a.ts', text: imports }])).toEqual([]);
    for (const owner of ['ee/ask/src/a.ts', 'ee/ai-runtime/src/a.ts']) {
      expect(checkAiImports([{ path: owner, text: imports }]).map((violation) => violation.specifier)).toEqual(['deepagents', 'langchain', '@langchain/anthropic']);
    }
  });

  it('refuses agent-kit and graph-analysis in the Ask package and in the runtime package, and lets the assistant agent package import agent-kit only', () => {
    const tools = "import { createFindCyclesTool } from '@neburyx-kit/agent-kit';";
    const library = "import { createAnalysisRunner } from '@neburyx-kit/graph-analysis';";
    for (const owner of ['ee/ask/src/a.ts', 'ee/ai-runtime/src/a.ts']) {
      expect(checkAiImports([{ path: owner, text: tools }]).map((violation) => violation.specifier)).toEqual(['@neburyx-kit/agent-kit']);
    }
    expect(checkAiImports([{ path: 'ee/assistant-agent/src/starter-analysis.ts', text: tools }])).toEqual([]);
    for (const owner of ['ee/ask/src/a.ts', 'ee/ai-runtime/src/a.ts', 'ee/assistant-agent/src/starter-analysis.ts']) {
      expect(checkAiImports([{ path: owner, text: library }]).map((violation) => violation.specifier)).toEqual(['@neburyx-kit/graph-analysis']);
    }
  });

  it('lets the Ask package import the assistant agent package and refuses it anywhere else', () => {
    const text = "import { runAgent } from '@neburyx/ee-assistant-agent';";
    expect(checkAiImports([{ path: 'ee/ask/src/a.ts', text }])).toEqual([]);
    expect(checkAiImports([{ path: 'ee/ai-runtime/src/a.ts', text }]).map((violation) => violation.specifier)).toEqual(['@neburyx/ee-assistant-agent']);
  });

  it('lets the AI packages import the kit libraries their model adapters use, and no other kit package', () => {
    const runtime = "import { createAnthropicModel } from '@neburyx-kit/llm-providers';\nimport type { TextModel } from '@neburyx-kit/llm-runtime';\nimport type { AuditEvent } from '@neburyx-kit/contracts';";
    expect(checkAiImports([{ path: 'ee/ai-runtime/src/a.ts', text: runtime }])).toEqual([]);
    expect(checkAiImports([{ path: 'ee/ai-runtime/src/a.ts', text: "import { x } from '@neburyx-kit/agent-kit';" }]).map((violation) => violation.specifier)).toEqual(['@neburyx-kit/agent-kit']);
    expect(checkAiImports([{ path: 'ee/assistant-agent/src/a.ts', text: "import { registerProfiles } from '@neburyx-kit/agent-kit';\nimport { x } from '@neburyx-kit/llm-providers';\nimport { y } from '@neburyx-kit/llm-runtime';" }])).toEqual([]);
    expect(checkAiImports([{ path: 'ee/ask/src/a.ts', text: "import type { TextModel } from '@neburyx-kit/llm-runtime';" }])).toEqual([]);
    expect(checkAiImports([{ path: 'ee/ask/src/a.ts', text: "import { x } from '@neburyx-kit/llm-providers';" }]).map((violation) => violation.specifier)).toEqual(['@neburyx-kit/llm-providers']);
    for (const name of ['graph-analysis', 'screening', 'grounded-answers']) {
      expect(checkAiImports([{ path: 'ee/assistant-agent/src/a.ts', text: `import { x } from '@neburyx-kit/${name}';` }]).map((violation) => violation.specifier)).toEqual([`@neburyx-kit/${name}`]);
    }
    for (const name of ['graph-analysis', 'screening']) {
      expect(checkAiImports([{ path: 'ee/ask/src/a.ts', text: `import { x } from '@neburyx-kit/${name}';` }]).map((violation) => violation.specifier)).toEqual([`@neburyx-kit/${name}`]);
    }
  });

  it('lets the Ask package import the shared contracts of the kit (for the projection types) and nothing from the API', () => {
    expect(checkAiImports([{ path: 'ee/ask/src/assistant/projection/a.ts', text: "import { parseProjection } from '@neburyx-kit/contracts';" }])).toEqual([]);
    expect(checkAiImports([{ path: 'ee/ask/src/assistant/projection/a.ts', text: "import { x } from '../../../../../services/api/src/mapping/roles.js';" }]).map((violation) => violation.rule)).toEqual(['ai-imports']);
  });

  it('lets the Ask package import the answer check library and refuses it in the other two AI packages', () => {
    const text = "import { judgeSentences } from '@neburyx-kit/grounded-answers';";
    expect(checkAiImports([{ path: 'ee/ask/src/a.ts', text }])).toEqual([]);
    for (const owner of ['ee/ai-runtime/src/a.ts', 'ee/assistant-agent/src/a.ts']) {
      expect(checkAiImports([{ path: owner, text }]).map((violation) => violation.specifier)).toEqual(['@neburyx-kit/grounded-answers']);
    }
  });

  describe("the agent's folders (each folder directly under ee/ask/src whose name starts with agent)", () => {
    const specifiers = (path: string, text: string) => checkAiImports([{ path, text }]).map((violation) => violation.specifier);

    it('refuses every package outside their narrower list, which the rest of the Ask package may import', () => {
      const refused = ['@neburyx/ee-ai-runtime', '@neburyx-kit/llm-runtime', '@neburyx-kit/llm-providers', '@neburyx-kit/grounded-answers', '@neburyx-kit/agent-kit', 'deepagents', 'langchain', '@langchain/core', 'neo4j-driver', '@neburyx/api'];
      const text = refused.map((name, index) => `import { x${index} } from '${name}';`).join('\n');
      for (const path of ['ee/ask/src/agent/plan.ts', 'ee/ask/src/agent-run/lifecycle.ts', 'ee/ask/src/agent-run/deeper/step.ts']) expect(specifiers(path, text)).toEqual(refused);
      expect(specifiers('ee/ask/src/agent-run/a.ts', "import { x } from '../../../../services/api/src/gate/gate.js';")).toEqual(['../../../../services/api/src/gate/gate.js']);
      expect(specifiers('ee/ask/src/classify/a.ts', "import { given } from '@neburyx/ee-ai-runtime';\nimport type { TextModel } from '@neburyx-kit/llm-runtime';")).toEqual([]);
    });

    it('accepts the host dispatch, the contracts, the audit package, pg, zod and Node built-ins', () => {
      const text = ["import { createHostDispatch } from '@neburyx/ee-assistant-agent';", "import { z } from 'zod';", "import pg from 'pg';", "import { x } from '@neburyx/contracts';", "import { y } from '@neburyx/ee-audit';", "import { randomUUID } from 'node:crypto';"].join('\n');
      expect(specifiers('ee/ask/src/agent-run/a.ts', text)).toEqual([]);
    });

    it('accepts an import within and between the folders, and refuses a hop into the rest of the Ask package', () => {
      expect(specifiers('ee/ask/src/agent-run/start.ts', "import { x } from './lifecycle.js';\nimport { y } from '../agent/plan.js';\nimport { z } from '../agent-run/index.js';")).toEqual([]);
      expect(specifiers('ee/ask/src/agent/plan.ts', "import { x } from '../assistant/settings.js';\nimport { y } from '../classify/model.js';\nimport { z } from '../index.js';")).toEqual(['../assistant/settings.js', '../classify/model.js', '../index.js']);
    });

    it('lets the folders reach only the named provider-free seams: the thread store for its types, and the analysis input with the projection it imports', () => {
      expect(specifiers('ee/ask/src/agent-run/a.ts', "import type { ThreadPool } from '../assistant/thread-store.js';")).toEqual([]);
      expect(specifiers('ee/ask/src/agent-run/a.ts', "import { createThreadStore } from '../assistant/thread-store.js';")).toEqual(['../assistant/thread-store.js']);
      expect(specifiers('ee/ask/src/agent/a.ts', "import { readInput } from '../assistant/analysis-input.js';\nimport { buildProjection } from '../assistant/projection/build.js';")).toEqual([]);
      expect(specifiers('ee/ask/src/agent/a.ts', "import { x } from '../assistant/thread-epoch.js';")).toEqual(['../assistant/thread-epoch.js']);
    });

    it('matches a folder on a directory boundary: a file whose name only starts with the prefix keeps the rules of the Ask package', () => {
      expect(specifiers('ee/ask/src/agent-runner-old.ts', "import { given } from '@neburyx/ee-ai-runtime';\nimport { x } from './assistant/settings.js';")).toEqual([]);
      expect(specifiers('ee/ask/src/agent-run/a.ts', "import { x } from '../agent-runner-old.js';")).toEqual(['../agent-runner-old.js']);
      expect(specifiers('ee/ask/agent-run/a.ts', "import { given } from '@neburyx/ee-ai-runtime';")).toEqual([]);
    });

    it('covers a new file and a new folder of the group with no edit of a list', () => {
      expect(fixture('ai-agent-new-folder')).toMatchObject([{ rule: 'ai-imports', file: 'ee/ask/src/agent-later/new-step.ts', line: 2, specifier: '@neburyx/ee-ai-runtime' }]);
    });

    it('names the file, the line, the import and the rule, and no value of the file', () => {
      const report = formatViolations(fixture('ai-agent-new-folder'));
      expect(report).toBe(`ee/ask/src/agent-later/new-step.ts:2 imports '@neburyx/ee-ai-runtime': the folders ee/ask/src/agent* may import only @neburyx/contracts, @neburyx/ee-assistant-agent, @neburyx/ee-audit, pg, zod and Node built-ins [ai-imports]`);
      expect(report).not.toContain('SECRET-VALUE');
    });
  });

  it('passes on the real tree', () => {
    const real = loadTree(repoRoot, { include: AI_IMPORT_SCAN_ROOTS });
    expect(real.map((file) => file.path)).toContain('ee/ai-runtime/src/index.ts');
    expect(formatViolations(checkAiImports(real))).toBe('');
  }, 30_000);
});
