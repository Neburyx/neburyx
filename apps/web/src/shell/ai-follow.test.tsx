// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { me } from '../test-utils.js';
import { createShellData, ShellDataProvider, useAiAvailabilityWhenProvided, useRereadAiWhenProvided, useWhenAiTurnsOff, type AiFeature } from './shell-data.js';

afterEach(cleanup);

type Status = Awaited<ReturnType<ReturnType<typeof fakeClient>['getAiStatus']>>;

const status = (ask: boolean): Status => ({ ok: true, value: { ask: { available: ask }, summary: { available: true }, assistant: { available: false } } });
const gone: Status = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };

function open(answers: Status[], identityMode: 'sso' | 'none' = 'sso') {
  let asked = 0;
  const stop = vi.fn();
  let refuse: (feature: AiFeature) => void = () => undefined;
  const client = fakeClient({
    getMe: async () => ({ ok: true, value: me({ identityMode }) }),
    getSignInFacts: async () => gone as never,
    getSources: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }),
    getAiStatus: async () => answers[Math.min(asked++, answers.length - 1)] as Status,
  });
  function Shown() {
    refuse = useRereadAiWhenProvided();
    useWhenAiTurnsOff('ask', stop);
    return <p>ask {useAiAvailabilityWhenProvided('ask')}</p>;
  }
  render(
    <ShellDataProvider store={createShellData(client)}>
      <Shown />
    </ShellDataProvider>,
  );
  return { stop, refuse: () => act(async () => refuse('ask')), focus: () => act(async () => void window.dispatchEvent(new Event('focus'))), asked: () => asked };
}

describe('an open page follows the switches', () => {
  it('reads the status again when the window is back, and gives up what is out when the feature went', async () => {
    const page = open([status(true), status(false), status(true)]);
    expect(await screen.findByText('ask available')).toBeTruthy();
    await page.focus();
    expect(await screen.findByText('ask unavailable')).toBeTruthy();
    expect(page.stop).toHaveBeenCalledTimes(1);
    await page.focus();
    expect(await screen.findByText('ask available')).toBeTruthy();
    expect(page.stop).toHaveBeenCalledTimes(1);
  });

  it('keeps what it knew when a read on return fails', async () => {
    const page = open([status(true), gone]);
    await screen.findByText('ask available');
    await page.focus();
    expect(screen.getByText('ask available')).toBeTruthy();
    expect(page.stop).not.toHaveBeenCalled();
  });

  it('does not offer a refused feature on the strength of an older answer when the read fails, until a read succeeds', async () => {
    const page = open([status(true), gone, status(true)]);
    await screen.findByText('ask available');
    await page.refuse();
    expect(screen.getByText('ask unavailable')).toBeTruthy();
    expect(page.asked()).toBe(2);
    await page.focus();
    expect(await screen.findByText('ask available')).toBeTruthy();
  });

  it('reads nothing on return where nobody signs in', async () => {
    const page = open([status(true)], 'none');
    await screen.findByText('ask available');
    await page.focus();
    await waitFor(() => expect(page.asked()).toBe(1));
  });
});
