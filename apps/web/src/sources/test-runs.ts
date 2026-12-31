import type { LastTest, SourceState } from '@neburyx/contracts';
import type { ApiClient, ApiFailure } from '../api/client.js';
import { boundedRead, SOURCE_TEST_WAIT_MS } from '../api/read-wait.js';
import { retryAfterMsOf } from '../failure-words.js';
import { answeredData, retainedFailure, type ShellData } from '../shell/shell-data.js';
import { createStore, readable, type ReadableStore } from '../state/store.js';
import { lastTestOfReport } from './health-facts.js';

export interface TestRun {
  readonly running: boolean;
  readonly waiting?: boolean;
  /** Last stored UTC shown before starting, or null where there was none. */
  readonly previousAt?: string | null;
  readonly failure?: ApiFailure;
  readonly held?: LastTest;
  readonly finishedState?: SourceState;
  /** A list fetched before this check may still show the previous verdict. */
  readonly finishedAt?: string;
}

export const IDLE: TestRun = { running: false };

type TestRunsState = ReadonlyMap<string, TestRun>;

export interface TestRuns extends ReadableStore<TestRunsState> {
  readonly start: (sourceId: string, previousAt?: string | null) => void;
}

/**
 * Runs and holds the tests of the sources, outside React, so a run goes on and keeps its answer when the person selects another source or leaves the page.
 * A report is held until the next sources answer, which the server made after storing the test and so replaces it.
 */
export function createTestRuns(client: ApiClient, shell: ReadableStore<ShellData>): TestRuns {
  const store = createStore<TestRunsState>(new Map());
  let seenAnswer = answeredData(shell.getState().sources);
  const active = new Map<string, AbortController>();
  const waits = new Map<string, ReturnType<typeof setTimeout>>();
  const accessKey = () => {
    const state = shell.getState();
    const me = answeredData(state.me);
    if (me === undefined || state.adminRefusal !== undefined || retainedFailure(state.me) !== undefined) return undefined;
    return JSON.stringify([me.principal.id, me.principal.role, me.identityMode, me.sources]);
  };
  let owner = accessKey();

  const update = (sourceId: string, change: (run: TestRun) => TestRun): void => {
    const next = new Map(store.getState());
    next.set(sourceId, change(next.get(sourceId) ?? IDLE));
    store.setState(next);
  };

  shell.subscribe(() => {
    const current = accessKey();
    if (owner !== undefined && current !== owner) {
      for (const pending of active.values()) pending.abort();
      for (const timer of waits.values()) clearTimeout(timer);
      active.clear();
      waits.clear();
      store.setState(new Map());
    }
    owner = current;
    const answer = answeredData(shell.getState().sources);
    if (answer === seenAnswer) return;
    seenAnswer = answer;
    const next = new Map<string, TestRun>();
    for (const [sourceId, run] of store.getState()) {
      const { held: _dropped, ...rest } = run;
      next.set(sourceId, rest);
    }
    store.setState(next);
  });

  const failed = (sourceId: string, failure: ApiFailure): void => {
    if (failure.code === 'ACCESS_CHANGED' || failure.code === 'ACCESS_DENIED' || failure.code === 'NOT_FOUND' || failure.code === 'UNAUTHENTICATED') {
      const current = shell.getState();
      const person = answeredData(current.me);
      if (person !== undefined && person.identityMode !== 'none') {
        if (person.principal.role === 'administrator' && current.refuseAdminRead !== undefined) {
          current.refuseAdminRead(failure);
          return;
        }
        current.reloadMe();
      }
    }
    const wait = retryAfterMsOf(failure) ?? 0;
    if (wait > 0) {
      const timer = setTimeout(() => {
        waits.delete(sourceId);
        update(sourceId, ({ waiting: _elapsed, ...run }) => run);
      }, wait);
      waits.set(sourceId, timer);
    }
    update(sourceId, (run) => ({ ...run, running: false, failure, waiting: wait > 0 }));
  };

  const start = (sourceId: string, previousAt?: string | null): void => {
    if (active.has(sourceId) || waits.has(sourceId)) return;
    const controller = new AbortController();
    active.set(sourceId, controller);
    update(sourceId, (run) => ({
      running: true,
      ...(previousAt === undefined ? {} : { previousAt }),
      ...(run.held === undefined ? {} : { held: run.held }),
    }));
    const check = async (): Promise<void> => {
      const result = await boundedRead((signal) => client.testSource(sourceId, signal), controller.signal, SOURCE_TEST_WAIT_MS)
        .catch(() => ({ ok: false as const, failure: { code: 'UNEXPECTED_FAILURE' as const } }));
      if (controller.signal.aborted) return;
      active.delete(sourceId);
      if (!result.ok) return failed(sourceId, result.failure);
      const report = result.value;
      update(sourceId, () => ({
        held: lastTestOfReport(report),
        running: false,
        finishedState: report.state,
        finishedAt: report.checkedAt,
      }));
      shell.getState().reloadSources();
    };
    void check();
  };

  return { ...readable(store), start };
}
