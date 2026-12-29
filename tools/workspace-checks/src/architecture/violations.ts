export type Rule = 'adapter-access' | 'demo-graph-isolated' | 'system-principal' | 'source-gate' | 'write-probe' | 'test-source-command' | 'init-command' | 'container-start' | 'open-core' | 'ai-imports' | 'pattern-events' | 'audit-routing' | 'tracing-guard' | 'kit-imports' | 'source-schema' | 'agent-testing-entry' | 'saved-lists' | 'team-tables' | 'policy-source' | 'cache-register' | 'cursor-version' | 'stored-results';

export interface Violation {
  readonly rule: Rule;
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
  readonly reason: string;
}

export function formatViolations(violations: readonly Violation[]): string {
  return violations.map((v) => `${v.file}:${v.line} imports '${v.specifier}': ${v.reason} [${v.rule}]`).join('\n');
}
