import { describe, expect, it, vi } from 'vitest';
import { sessionCleanupTask } from './cleanup-task.js';

describe('the task that deletes dead sessions', () => {
  it('runs once a day', () => {
    const [minute, hour, ...rest] = sessionCleanupTask({ deleteDead: () => Promise.resolve(0) }).schedule.split(' ');

    expect(Number(minute)).toBeGreaterThanOrEqual(0);
    expect(Number(hour)).toBeGreaterThanOrEqual(0);
    expect(rest).toEqual(['*', '*', '*']);
  });

  it('deletes through the store and fails when it fails', async () => {
    const deleteDead = vi.fn(() => Promise.resolve(3));
    await sessionCleanupTask({ deleteDead }).run();
    expect(deleteDead).toHaveBeenCalledOnce();

    await expect(sessionCleanupTask({ deleteDead: () => Promise.reject(new Error('down')) }).run()).rejects.toThrow('down');
  });
});
