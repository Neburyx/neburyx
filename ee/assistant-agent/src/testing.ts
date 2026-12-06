import { buildAnalysisRunner, type AnalysisSettings } from './starter-analysis.js';

/** A runner of a test's own, under any settings, on a clock the test moves and with a worker module of a test's own, outside the process's one: only a suite or a test-support module may call it, and only through this entry. */
export function analysisRunnerForTest(settings: AnalysisSettings, clock?: () => number, workerUrl?: URL): ReturnType<typeof buildAnalysisRunner> {
  return buildAnalysisRunner(settings, clock, workerUrl);
}
