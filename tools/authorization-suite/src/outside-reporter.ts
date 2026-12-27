import type { Reporter, TestModule } from 'vitest/node';
import { OUTSIDE, OUTSIDE_SAID } from './outside.ts';

type Failures = ReturnType<TestModule['errors']>;

/** Says what failed outside any test, a suite's teardown or a rejection nothing handled: the report of a run holds neither. */
export default class OutsideReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[], unhandled: readonly { readonly message: string }[]): void {
    const within: Failures[number][] = modules.flatMap((module) => [...module.errors(), ...[...module.children.allSuites()].flatMap((suite) => suite.errors())]);
    for (const { message } of [...unhandled, ...within]) process.stdout.write(`\n${OUTSIDE}${message.split('\n')[0] ?? ''}\n`);
    process.stdout.write(`\n${OUTSIDE_SAID}\n`);
  }
}
