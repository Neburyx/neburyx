import { parseCronItems, type CronItem } from 'graphile-worker';

export interface Task {
  readonly name: string;
  readonly run: (payload: unknown) => Promise<void>;
  readonly schedule?: string;
  /** The task runs once when the process starts, as well as on its schedule. */
  readonly runAtStart?: boolean;
  /** The queue its jobs run in, one at a time: the run at start and the runs of the schedule never overlap, in this process or another. */
  readonly queue?: string;
  /** The key its jobs are queued under, so that a job waiting under it is replaced instead of added. */
  readonly jobKey?: string;
  /** How many times a failed job is tried; the schedule is the next try when it is 1. */
  readonly maxAttempts?: number;
}

export const QUEUE_NAME_LIMIT = 128;

export class TaskConfigError extends Error {
  constructor(
    readonly taskName: string,
    reason: string,
  ) {
    super(`invalid configuration: task ${taskName} ${reason}`);
  }
}

function optionsOf(task: Task): CronItem['options'] {
  const options = {
    ...(task.queue === undefined ? {} : { queueName: task.queue }),
    ...(task.jobKey === undefined ? {} : { jobKey: task.jobKey }),
    ...(task.maxAttempts === undefined ? {} : { maxAttempts: task.maxAttempts }),
  };
  return Object.keys(options).length === 0 ? undefined : options;
}

export function cronItemsOf(tasks: readonly Task[]): readonly CronItem[] {
  return tasks.flatMap((task) => {
    if (task.schedule === undefined) return [];
    const options = optionsOf(task);
    return [{ task: task.name, match: task.schedule, identifier: task.name, ...(options === undefined ? {} : { options }) }];
  });
}

function optionProblem(task: Task): string | undefined {
  if (task.queue === '') return 'has an empty queue name';
  if (task.queue !== undefined && task.queue.length > QUEUE_NAME_LIMIT) return `has a queue name longer than ${QUEUE_NAME_LIMIT} characters`;
  if (task.jobKey === '') return 'has an empty job key';
  if (task.maxAttempts !== undefined && (!Number.isInteger(task.maxAttempts) || task.maxAttempts < 1)) return 'has a number of attempts that is not a positive whole number';
  return undefined;
}

export function validateTasks(tasks: readonly Task[]): void {
  const seen = new Set<string>();
  for (const task of tasks) {
    if (seen.has(task.name)) throw new TaskConfigError(task.name, 'registered twice');
    seen.add(task.name);
    const problem = optionProblem(task);
    if (problem !== undefined) throw new TaskConfigError(task.name, problem);
    if (task.schedule === undefined) continue;
    try {
      parseCronItems([{ task: task.name, match: task.schedule, identifier: task.name }]);
    } catch {
      throw new TaskConfigError(task.name, 'has a schedule that is not a valid cron expression');
    }
  }
}
