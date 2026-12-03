import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../workspace.js';
import { TRACING_GUARD_SCAN_ROOTS, checkTracingGuard } from './tracing-guard.js';
import { loadTree } from './tree.js';
import type { SourceFile } from './tree.js';
import { formatViolations } from './violations.js';

const SRC = 'ee/assistant-agent/src';
const loader: SourceFile = { path: `${SRC}/tracing-guard-load.ts`, text: "import { clearTracingVariables } from './tracing-guard.js';\nclearTracingVariables();" };
const enforcing = (name: string, extra = ''): SourceFile => ({ path: `${SRC}/${name}`, text: `import './tracing-guard-load.js';\nimport { tool } from 'langchain';\n${extra}\nclearTracingVariables();` });
const clean: SourceFile[] = [loader, enforcing('agent-run.ts'), enforcing('chat-model.ts'), { path: `${SRC}/types.ts`, text: "import type { BaseChatModel } from '@langchain/core/language_models/chat_models';" }];
const reasons = (files: SourceFile[]) => checkTracingGuard(files).map((violation) => `${violation.file}: ${violation.reason}`);

describe('the guard that keeps the assistant from tracing', () => {
  it('passes when the loader comes first in every file that loads the stack, and a type-only import needs none', () => {
    expect(checkTracingGuard(clean)).toEqual([]);
  });

  it('fails when the loader is removed', () => {
    expect(reasons(clean.filter((file) => file !== loader))).toEqual([expect.stringContaining('is missing')]);
  });

  it('fails when the loader no longer calls the guard', () => {
    expect(reasons([{ ...loader, text: "import './tracing-guard.js';" }, ...clean.slice(1)])).toEqual([expect.stringContaining('must import the guard and call')]);
  });

  it('fails when a file that loads the stack does not begin with the loader, whether it has none or puts it second', () => {
    const none: SourceFile = { path: `${SRC}/new.ts`, text: "import { ChatAnthropic } from '@langchain/anthropic';" };
    const second: SourceFile = { path: `${SRC}/second.ts`, text: "import { tool } from 'langchain';\nimport './tracing-guard-load.js';" };
    expect(checkTracingGuard([...clean, none, second]).map((violation) => violation.file)).toEqual([none.path, second.path]);
  });

  it('fails on a re-export of the stack that has no loader before it', () => {
    expect(checkTracingGuard([...clean, { path: `${SRC}/testing.ts`, text: "export { fakeModel } from '@langchain/core/testing';" }]).map((violation) => violation.file)).toEqual([`${SRC}/testing.ts`]);
  });

  it('fails on a dynamic import or a require of the stack, which no order guards', () => {
    const dynamic: SourceFile = { path: `${SRC}/late.ts`, text: "import './tracing-guard-load.js';\nconst agents = await import('deepagents');" };
    expect(reasons([...clean, dynamic])).toEqual([expect.stringContaining('only by a static import')]);
  });

  it('fails when the file that runs a turn or builds a model stops calling the guard', () => {
    expect(reasons([loader, { path: `${SRC}/agent-run.ts`, text: "import './tracing-guard-load.js';\nimport { tool } from 'langchain';" }, clean[2] as SourceFile])).toEqual([`${SRC}/agent-run.ts: must call clearTracingVariables() when a turn or a model is started`]);
  });

  it('skips test files and test stand-ins', () => {
    expect(checkTracingGuard([...clean, { path: `${SRC}/x.test.ts`, text: "import { tool } from 'langchain';" }, { path: `${SRC}/testing/y.ts`, text: "import { tool } from 'langchain';" }])).toEqual([]);
  });

  it('passes on the real tree', () => {
    const real = loadTree(join(repoRoot), { include: TRACING_GUARD_SCAN_ROOTS });
    expect(real.map((file) => file.path)).toContain(`${SRC}/tracing-guard-load.ts`);
    expect(formatViolations(checkTracingGuard(real))).toBe('');
  }, 30_000);
});
