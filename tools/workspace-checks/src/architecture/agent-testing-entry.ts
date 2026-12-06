import { readImports } from './imports.js';
import { isFileModule, isInside, resolveRelative } from './resolve.js';
import type { SourceFile } from './tree.js';
import type { Violation } from './violations.js';

export const AGENT_TESTING_SCAN_ROOTS: readonly string[] = ['ee', 'services'];

const PACKAGE = 'ee/assistant-agent/src';
const ENTRY = '@neburyx/ee-assistant-agent/testing';
/** The package's module of test helpers, which its `./testing` subpath exports. */
const TESTING_MODULE = `${PACKAGE}/testing`;
/** Whether a file can name the testing module: its text holds the word, or an escape that could write a letter of it. */
const CAN_NAME_TESTING = /testing|\\/;
const HELPER = /\banalysisRunnerForTest\b/;
/** The runner builder with its injectable clock and worker, which only the analysis module and the testing module name. */
const BUILDER = /\bbuildAnalysisRunner\b/;
const BUILDER_HOME = `${PACKAGE}/starter-analysis.ts`;
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
/** The test-support folders, which only tests import, as the other import checks treat them. */
const TEST_SUPPORT: readonly string[] = ['ee/ask/src/testing', 'services/api/src/testing', `${PACKAGE}/testing`];
const SCOPES: readonly string[] = ['services/api/src', PACKAGE];

const inScope = (path: string): boolean => SCOPES.some((scope) => isInside(path, scope)) || /^ee\/[^/]+\/src\//.test(path);
const isProduction = (path: string): boolean => !TEST_FILE.test(path) && !TEST_SUPPORT.some((folder) => isInside(path, folder)) && path.replace(/\.[cm]?[jt]sx?$/, '') !== TESTING_MODULE;

/**
 * The runner made for tests stays off the production paths: a production file imports and re-exports nothing from the package's
 * testing entry, a production module of the package does not import the module behind it, and the helper is written only there.
 */
export function checkAgentTestingEntry(files: readonly SourceFile[], read: typeof readImports = readImports): Violation[] {
  const violations: Violation[] = [];
  for (const file of files) {
    if (!inScope(file.path) || !isProduction(file.path)) continue;
    const inPackage = isInside(file.path, PACKAGE);
    if (inPackage) {
      const line = file.text.split('\n').findIndex((text) => HELPER.test(text));
      if (line !== -1) violations.push({ rule: 'agent-testing-entry', file: file.path, line: line + 1, specifier: 'analysisRunnerForTest', reason: 'the runner made for tests is written only in the testing module of the package' });
    }
    if (file.path !== BUILDER_HOME) {
      const line = file.text.split('\n').findIndex((text) => BUILDER.test(text));
      if (line !== -1) violations.push({ rule: 'agent-testing-entry', file: file.path, line: line + 1, specifier: 'buildAnalysisRunner', reason: 'the runner builder is named only in the analysis module and the testing module of the package' });
    }
    if (!CAN_NAME_TESTING.test(file.text)) continue;
    for (const ref of read(file.path, file.text)) {
      const resolved = resolveRelative(file.path, ref.specifier);
      const toTesting = ref.specifier === ENTRY || (inPackage && resolved !== undefined && isFileModule(resolved, TESTING_MODULE));
      if (toTesting) violations.push({ rule: 'agent-testing-entry', file: file.path, line: ref.line, specifier: ref.specifier, reason: 'the testing entry of the assistant agent package is imported by test files and test-support modules only' });
    }
  }
  return violations;
}
