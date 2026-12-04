import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { TRACING_GUARD_SCAN_ROOTS, checkTracingGuard } from './tracing-guard.js';
import { loadTree } from './tree.js';
import type { SourceFile } from './tree.js';
import { formatViolations } from './violations.js';

const SRC = 'ee/assistant-agent/src';
const file = (name: string, text: string): SourceFile => ({ path: `${SRC}/${name}`, text });
const LOADER = file('tracing-guard-load.ts', "import { clearTracingVariables } from './tracing-guard.js';\nclearTracingVariables();");
const TURN = "import './tracing-guard-load.js';\nimport { clearTracingVariables } from './tracing-guard.js';\nimport { tool } from 'langchain';\nexport const run = () => clearTracingVariables();";
const RUNTIME = 'ee/ai-runtime/src';
const runtimeFile = (name: string, text: string): SourceFile => ({ path: `${RUNTIME}/${name}`, text });
const RUNTIME_LOADER = runtimeFile('tracing-guard-load.ts', "import { clearTracingVariables } from './tracing-guard.js';\nclearTracingVariables();");
const CLEAN: readonly SourceFile[] = [LOADER, file('agent-port.ts', TURN), file('chat-port.ts', TURN), file('types.ts', "import type { BaseChatModel } from '@langchain/core/language_models/chat_models';\nexport type { Runnable } from '@langchain/core/runnables';"), RUNTIME_LOADER];
const without = (name: string): SourceFile[] => CLEAN.filter((candidate) => candidate.path !== `${SRC}/${name}`);
const reasons = (files: readonly SourceFile[]): string[] => checkTracingGuard(files).map((violation) => `${violation.file}:${violation.line} ${violation.reason}`);

describe('the guard that keeps the assistant from tracing', () => {
  it('passes when the loader runs first, and type-only imports and re-exports need none', () => {
    expect(checkTracingGuard(CLEAN)).toEqual([]);
  });

  it('fails when the loader is removed', () => {
    expect(reasons(without('tracing-guard-load.ts'))[0]).toContain('is missing');
  });

  it.each([
    ['a call that is only a comment', "import { clearTracingVariables } from './tracing-guard.js';\n// clearTracingVariables();"],
    ['a call of a function of the same name that is not the guard\'s', "import { other } from './tracing-guard.js';\nconst clearTracingVariables = () => undefined;\nclearTracingVariables();"],
    ['a call inside a function that is never run', "import { clearTracingVariables } from './tracing-guard.js';\nexport const later = () => clearTracingVariables();"],
  ])('fails when the loader has %s', (_name, text) => {
    expect(reasons([file('tracing-guard-load.ts', text), ...CLEAN.slice(1)])).toEqual([expect.stringContaining('must import clearTracingVariables')]);
  });

  it('fails when the loader loads the stack before the guard runs, or anything but the guard', () => {
    const text = "import { tool } from 'langchain';\nimport { clearTracingVariables } from './tracing-guard.js';\nclearTracingVariables();";
    expect(reasons([file('tracing-guard-load.ts', text), ...CLEAN.slice(1)])).toEqual([expect.stringContaining('loads only the guard')]);
  });

  it('fails when a file that loads the stack has no loader import, or puts it after the stack, or imports another file of that name', () => {
    const none = file('none.ts', "import { ChatAnthropic } from '@langchain/anthropic';");
    const second = file('second.ts', "import { tool } from 'langchain';\nimport './tracing-guard-load.js';");
    const other = file('nested/deep.ts', "import '../tracing-guard-load.js';\nimport { tool } from 'langchain';");
    const wrong = file('nested/wrong.ts', "import './tracing-guard-load.js';\nimport { tool } from 'langchain';");
    expect(checkTracingGuard([...CLEAN, none, second, other, wrong]).map((violation) => violation.file)).toEqual([none.path, second.path, wrong.path]);
  });

  it.each([
    ['a re-export', "export { fakeModel } from '@langchain/core/testing';"],
    ['a bare import', "import 'deepagents';"],
    ['langsmith itself', "import { Client } from 'langsmith/client';"],
    ['a sub-path of a LangChain package', "import { x } from 'langchain/agents';"],
    ['an import = require', "import x = require('langchain');"],
  ])('fails on %s with no loader before it', (_name, text) => {
    expect(checkTracingGuard([...CLEAN, file('late.ts', text)])).toHaveLength(1);
  });

  it.each([
    ['a dynamic import', "import './tracing-guard-load.js';\nconst agents = await import('deepagents');"],
    ['a require', "import './tracing-guard-load.js';\nconst agents = require('langchain');"],
    ['a call of createRequire written out', "import './tracing-guard-load.js';\nconst agents = createRequire(import.meta.url)('langsmith');"],
    ['a call of a name made by createRequire', "import './tracing-guard-load.js';\nconst load = createRequire(import.meta.url);\nconst agents = load('langchain');"],
  ])('fails on %s of the stack, which no order guards', (_name, text) => {
    expect(reasons([...CLEAN, file('late.ts', text)])).toEqual([expect.stringContaining('only by a static import')]);
  });

  it('fails on a createRequire load outside the package too', () => {
    expect(checkTracingGuard([...CLEAN, { path: 'services/api/src/z.ts', text: "const load = createRequire(import.meta.url);\nload('@langchain/core');" }]).map((violation) => violation.file)).toEqual(['services/api/src/z.ts']);
  });

  it('fails on a load whose module is computed', () => {
    expect(reasons([...CLEAN, file('computed.ts', "const name = 'lang' + 'chain';\nawait import(name);")])).toEqual([expect.stringContaining('computed')]);
  });

  it('does not take another package for the stack', () => {
    expect(checkTracingGuard([...CLEAN, file('other.ts', "import { x } from 'langchain-other';\nimport { y } from 'langsmith-fake';")])).toEqual([]);
  });

  it('fails when a file that starts a turn or a model no longer calls the guard, or only names it', () => {
    const named = file('agent-port.ts', "import './tracing-guard-load.js';\nimport { clearTracingVariables } from './tracing-guard.js';\nimport { tool } from 'langchain';\nexport const names = [clearTracingVariables];");
    expect(reasons([...without('agent-port.ts'), named])).toEqual([`${SRC}/agent-port.ts:1 must import clearTracingVariables from the guard and call it when a turn or a model is started`]);
    expect(reasons(without('agent-port.ts'))[0]).toContain('is missing');
  });

  it('fails on a load of the stack outside the package, in the API or an extension', () => {
    expect(checkTracingGuard([...CLEAN, { path: 'services/api/src/x.ts', text: "import { tool } from 'langchain';" }, { path: 'ee/ask/src/y.ts', text: "const m = await import('@langchain/core/runnables');" }]).map((violation) => violation.file)).toEqual(['services/api/src/x.ts', 'ee/ask/src/y.ts']);
    const late = file('agent-port.ts', "import { runAgent } from '@neburyx-kit/agent-kit';\nimport './tracing-guard-load.js';\nimport { clearTracingVariables } from './tracing-guard.js';\nexport const names = [runAgent, clearTracingVariables()];");
    expect(reasons([...without('agent-port.ts'), late])).toEqual([`${SRC}/agent-port.ts:1 loads the tracing stack, so its first import must be the loader of the guard, which clears the tracing variables`]);
  });

  it('treats the kit libraries whose entry points load the stack as the stack: a first import of the loader is needed in both packages, and no other package loads them', () => {
    const kit = "import { createAnthropicModel } from '@neburyx-kit/llm-providers';";
    expect(checkTracingGuard([...CLEAN, runtimeFile('text.ts', `import './tracing-guard-load.js';\n${kit}`), file('chat.ts', `import './tracing-guard-load.js';\nimport { x } from '@neburyx-kit/agent-kit';`)])).toEqual([]);
    expect(reasons([...CLEAN, runtimeFile('text.ts', kit)])).toEqual([`${RUNTIME}/text.ts:1 loads the tracing stack, so its first import must be the loader of the guard, which clears the tracing variables`]);
    expect(reasons([...CLEAN, runtimeFile('text.ts', `import './tracing-guard-load.js';\nimport { x } from '@neburyx-kit/llm-runtime';\nimport { y } from './elsewhere.js';`)])).toEqual([]);
    expect(reasons([...CLEAN, { path: 'ee/ask/src/p.ts', text: "import { createLocalModel } from '@neburyx-kit/llm-providers';" }])).toEqual([expect.stringContaining('only the AI runtime and the assistant agent packages')]);
    expect(checkTracingGuard([...CLEAN, { path: 'ee/ask/src/p.ts', text: "import type { TextModel } from '@neburyx-kit/llm-runtime';" }])).toEqual([]);
  });

  it('needs the loader of the runtime package too', () => {
    expect(reasons(CLEAN.filter((candidate) => candidate.path !== RUNTIME_LOADER.path))[0]).toContain('is missing');
  });

  it('skips test files and test stand-ins', () => {
    expect(checkTracingGuard([...CLEAN, file('x.test.ts', "import { tool } from 'langchain';"), file('testing/y.ts', "import { tool } from 'langchain';")])).toEqual([]);
  });

  it('passes on the real tree', () => {
    const real = loadTree(repoRoot, { include: TRACING_GUARD_SCAN_ROOTS });
    expect(real.map((candidate) => candidate.path)).toEqual(expect.arrayContaining([`${SRC}/tracing-guard-load.ts`, `${RUNTIME}/tracing-guard-load.ts`]));
    expect(formatViolations(checkTracingGuard(real))).toBe('');
  }, 30_000);
});
