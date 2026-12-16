import { describe, expect, it } from 'vitest';
import { QUEUE_NAME_LIMIT, TaskConfigError, cronItemsOf, validateTasks, type Task } from './tasks.js';

const task = (name: string, schedule?: string): Task => ({ name, run: () => Promise.resolve(), ...(schedule === undefined ? {} : { schedule }) });

describe('validateTasks', () => {
  it('accepts no tasks, several tasks and a valid schedule', () => {
    expect(() => validateTasks([])).not.toThrow();
    expect(() => validateTasks([task('a'), task('b', '* * * * *'), task('c', '*/5 3 * * 1')])).not.toThrow();
  });

  it('names a task that is registered twice', () => {
    const failure = (): void => validateTasks([task('purge'), task('other'), task('purge')]);
    expect(failure).toThrow(TaskConfigError);
    expect(failure).toThrow('invalid configuration: task purge registered twice');
  });

  it.each(['', 'never', '61 * * * *', '* * *', '* * * * * * *'])('names a task whose schedule %j is not a cron expression', (schedule) => {
    const failure = (): void => validateTasks([task('expire', schedule)]);
    expect(failure).toThrow(TaskConfigError);
    expect(failure).toThrow('invalid configuration: task expire has a schedule that is not a valid cron expression');
  });
});

describe('the options of a task', () => {
  const sealing = (): Task => ({ name: 'audit-seals', run: () => Promise.resolve(), schedule: '* * * * *', runAtStart: true, queue: 'audit-seals', jobKey: 'audit-seals', maxAttempts: 1 });

  it('reach the cron item as the queue name, the job key and the number of attempts', () => {
    expect(cronItemsOf([sealing()])).toEqual([{ task: 'audit-seals', match: '* * * * *', identifier: 'audit-seals', options: { queueName: 'audit-seals', jobKey: 'audit-seals', maxAttempts: 1 } }]);
  });

  it('leave a task without them as it was, with no options at all', () => {
    expect(cronItemsOf([task('purge', '0 3 * * *')])).toEqual([{ task: 'purge', match: '0 3 * * *', identifier: 'purge' }]);
  });

  it('are accepted when they are valid, with the longest queue name', () => {
    expect(() => validateTasks([sealing(), { ...task('long'), queue: 'q'.repeat(QUEUE_NAME_LIMIT) }])).not.toThrow();
  });

  it.each([
    ['an empty queue name', { queue: '' }, 'has an empty queue name'],
    ['a queue name that is too long', { queue: 'q'.repeat(QUEUE_NAME_LIMIT + 1) }, `has a queue name longer than ${QUEUE_NAME_LIMIT} characters`],
    ['an empty job key', { jobKey: '' }, 'has an empty job key'],
    ['no attempts', { maxAttempts: 0 }, 'has a number of attempts that is not a positive whole number'],
    ['half an attempt', { maxAttempts: 1.5 }, 'has a number of attempts that is not a positive whole number'],
  ] as const)('are refused with a message that names the task and the field: %s', (_name, change, reason) => {
    const failure = (): void => validateTasks([{ ...sealing(), ...change }]);
    expect(failure).toThrow(TaskConfigError);
    expect(failure).toThrow(`invalid configuration: task audit-seals ${reason}`);
  });
});
