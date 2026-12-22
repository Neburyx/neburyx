import { afterEach, describe, expect, it, vi } from 'vitest';
import { sampleBanner } from './banner-fixtures.js';
import { createBannerController } from './banner-controller.js';
import { createRequestTracker, RUNNING_DELAY_MS } from './request-tracker.js';

describe('a standing banner the person can dismiss', () => {
  it('is taken away for good on dismiss, and runs onDismiss once', () => {
    const controller = createBannerController();
    const onDismiss = vi.fn();
    controller.setStanding(sampleBanner({ id: 'standing', onDismiss }));
    controller.dismiss('standing');
    expect(controller.view.getState().banner).toBeUndefined();
    controller.clear();
    expect(controller.view.getState().banner).toBeUndefined();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('comes back after a request banner that replaced it is dismissed, and is still dismissible', () => {
    const controller = createBannerController();
    const onDismiss = vi.fn();
    controller.setStanding(sampleBanner({ id: 'standing', onDismiss }));
    controller.show(sampleBanner({ id: 'request' }));
    controller.dismiss('request');
    expect(controller.view.getState().banner?.id).toBe('standing');
    expect(onDismiss).not.toHaveBeenCalled();
    controller.dismiss('standing');
    expect(controller.view.getState().banner).toBeUndefined();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('keeps coming back when it has no onDismiss', () => {
    const controller = createBannerController();
    controller.setStanding(sampleBanner({ id: 'standing', dismissible: false }));
    controller.dismiss('standing');
    expect(controller.view.getState().banner?.id).toBe('standing');
  });
});

describe('a standing banner and a slow request', () => {
  const begin = (yields: boolean) => {
    vi.useFakeTimers();
    const controller = createBannerController();
    controller.setStanding(sampleBanner({ id: 'standing', ...(yields ? { yields: true } : {}) }));
    const cancel = vi.fn();
    const tracked = createRequestTracker(controller, { titleOf: () => undefined, timeoutOf: () => 5000 }).begin({ kind: 'preview', ref: { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' }, cancel, again: () => undefined });
    vi.advanceTimersByTime(RUNNING_DELAY_MS);
    return { controller, tracked, cancel };
  };
  afterEach(() => vi.useRealTimers());

  it('gives way to Running and its Cancel when it says it does, and comes back when the request ends', () => {
    const { controller, tracked } = begin(true);
    expect(controller.view.getState().banner?.id).toBe('running');
    expect(controller.view.getState().banner?.actions.map((action) => action.label)).toEqual(['Cancel']);
    tracked.finish();
    expect(controller.view.getState().banner?.id).toBe('standing');
  });

  it('stays when it does not', () => {
    const { controller, tracked } = begin(false);
    expect(controller.view.getState().banner?.id).toBe('standing');
    tracked.finish();
  });
});

describe('a slow request of a workspace that was left', () => {
  const rig = () => {
    vi.useFakeTimers();
    const controller = createBannerController();
    let shown = 'first';
    const tracker = createRequestTracker(controller, { titleOf: () => undefined, timeoutOf: () => 5000, workspace: () => shown });
    const begin = () => tracker.begin({ kind: 'preview', ref: { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' }, cancel: () => undefined, again: () => undefined });
    const move = (to: string) => {
      shown = to;
      controller.clear();
      controller.setStanding(sampleBanner({ id: 'standing', yields: true }));
    };
    return { controller, begin, move, id: () => controller.view.getState().banner?.id };
  };
  afterEach(() => vi.useRealTimers());

  it('never takes the banner of the next one, however late it becomes slow', () => {
    const { begin, move, id } = rig();
    begin();
    move('second');
    vi.advanceTimersByTime(RUNNING_DELAY_MS * 3);
    expect(id()).toBe('standing');
  });

  it('leaves the next one when it was already shown, and comes back with its own', () => {
    const { begin, move, id } = rig();
    const tracked = begin();
    vi.advanceTimersByTime(RUNNING_DELAY_MS);
    expect(id()).toBe('running');
    move('second');
    vi.advanceTimersByTime(RUNNING_DELAY_MS);
    expect(id()).toBe('standing');
    move('first');
    vi.advanceTimersByTime(RUNNING_DELAY_MS);
    expect(id()).toBe('running');
    tracked.finish();
    expect(id()).toBe('standing');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('shows the request of the workspace on screen while an older one of another runs on', () => {
    const { controller, begin, move, id } = rig();
    begin();
    vi.advanceTimersByTime(RUNNING_DELAY_MS);
    move('second');
    const own = begin();
    vi.advanceTimersByTime(RUNNING_DELAY_MS);
    expect(id()).toBe('running');
    own.finish();
    vi.advanceTimersByTime(RUNNING_DELAY_MS);
    expect(controller.view.getState().banner?.id).toBe('standing');
  });
});
