export interface Problem {
  readonly shape: string;
  readonly message: string;
}

/** One line per problem, naming the shape and the rule (and the fixture, where the runner names one); the runners return no fixture value, so none is printed. */
export function problemLines(problems: readonly Problem[]): string[] {
  return problems.map((problem) => `${problem.shape}: ${problem.message}`);
}
