import { describe, expect, it } from 'vitest';
import { runsProblems, type Runs } from './command-runs.js';

const made = { action: 'thing.make', result: 'success', path: 'privileged' } as const;
const purged = { action: 'thing.purge', result: 'success', path: 'privileged' } as const;

const sound: Runs = {
  rules: {
    make: { releases: 'application', events: [{ name: 'thing.make', path: 'privileged' }] },
    list: { releases: 'application', none: 'nothing is changed' },
  },
  commands: { make: [{ events: [made] }], list: [{ events: [] }] },
  jobs: { 'purge-things': { events: ['thing.purge'] }, sweep: { events: [] } },
  jobRuns: { 'purge-things': { events: [purged] }, sweep: { events: [] } },
};

describe('the check that every command row and listed job has a run', () => {
  it('accepts runs that match both lists', () => {
    expect(runsProblems(sound)).toEqual([]);
  });

  it.each<[string, Partial<Runs>, string]>([
    ['a command row with no run', { commands: { make: [{ events: [made] }] } }, 'list: no call'],
    ['a command row whose list of runs is empty', { commands: { ...sound.commands, list: [] } }, 'list: no call'],
    ['a run of a command that has no row', { commands: { ...sound.commands, gone: [{ events: [] }] } }, 'gone: a call with no row'],
    ['an event of a row that no run expects', { commands: { ...sound.commands, make: [{ events: [] }] } }, 'make: no call expects thing.make privileged'],
    ['an event expected of a row that records nothing', { commands: { ...sound.commands, list: [{ events: [made] }] } }, 'list: expects thing.make privileged'],
    ['a listed job with no run', { jobRuns: { sweep: { events: [] } } }, 'the job purge-things has no run'],
    ['a run of a job that is not listed', { jobs: { sweep: { events: [] } } }, 'the job purge-things has a run and is not listed'],
    ['an event of a job that its run does not expect', { jobRuns: { ...sound.jobRuns, 'purge-things': { events: [] } } }, 'the run of the job purge-things does not expect thing.purge'],
    ['an event expected of a job that records nothing', { jobRuns: { ...sound.jobRuns, sweep: { events: [purged] } } }, 'the run of the job sweep expects thing.purge'],
  ])('reports %s', (_case, changed, words) => {
    expect(runsProblems({ ...sound, ...changed })).toEqual(expect.arrayContaining([expect.stringContaining(words)]));
  });
});
