import type { AuditRule } from '../../../services/api/src/audit/route-rules.js';
import type { Job } from './privileged.js';
import { eventProblems, type Expected } from './route-events.js';

/** The rows one run of a command or a job has to add to the trail. */
export interface RunExpectation {
  readonly events: readonly Expected[];
}

export interface Runs {
  readonly rules: Readonly<Record<string, AuditRule>>;
  readonly commands: Readonly<Record<string, readonly RunExpectation[]>>;
  readonly jobs: Readonly<Record<string, Job>>;
  /** The run of each job that has something to do. */
  readonly jobRuns: Readonly<Record<string, RunExpectation>>;
}

function jobRunProblems(jobs: Runs['jobs'], jobRuns: Runs['jobRuns']): readonly string[] {
  const unrun = Object.keys(jobs)
    .filter((name) => !(name in jobRuns))
    .map((name) => `the job ${name} has no run`);
  const unlisted = Object.keys(jobRuns)
    .filter((name) => !(name in jobs))
    .map((name) => `the job ${name} has a run and is not listed`);
  const differing = Object.entries(jobRuns).flatMap(([name, run]) => {
    const job = jobs[name];
    if (job === undefined) return [];
    const reached = run.events.map((event) => event.action);
    return [
      ...reached.filter((action) => !job.events.includes(action)).map((action) => `the run of the job ${name} expects ${action}, which the list does not say`),
      ...job.events.filter((action) => !reached.includes(action)).map((action) => `the run of the job ${name} does not expect ${action}`),
    ];
  });
  return [...unrun, ...unlisted, ...differing];
}

/** Where the runs and the two lists disagree: a command row or a listed job with no run, a run of neither, and an event one side has and the other does not. */
export function runsProblems({ rules, commands, jobs, jobRuns }: Runs): readonly string[] {
  const calls = Object.fromEntries(Object.entries(commands).map(([row, success]) => [row, { success }]));
  return [...eventProblems(Object.keys(rules), calls, rules), ...jobRunProblems(jobs, jobRuns)];
}
