import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createShellData, ShellDataProvider } from '../shell/shell-data.js';
import { aiStatus, clientWith, me } from '../test-utils.js';
import { AiPanelGate } from './ai-panel-gate.js';

afterEach(cleanup);

async function draw(person: ReturnType<typeof me>) {
  const close = vi.fn();
  const mounted = vi.fn();
  function Panel() {
    mounted();
    return <p>The panel</p>;
  }
  render(
    <ShellDataProvider store={createShellData(clientWith({ me: person, sources: [], aiStatus: aiStatus({ ask: true }) }))}>
      <AiPanelGate feature="ask" close={close}>
        <Panel />
      </AiPanelGate>
    </ShellDataProvider>,
  );
  await act(async () => undefined);
  return { close, mounted };
}

describe('the panel of an AI feature', () => {
  it('is closed and not drawn for a person whose role may not use AI features', async () => {
    const { close, mounted } = await draw(me({ capabilities: ['explore'] }));
    expect(screen.queryByText('The panel')).toBeNull();
    expect(mounted).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });

  it('is drawn and left open for everyone who may', async () => {
    const { close, mounted } = await draw(me());
    expect(screen.getByText('The panel')).toBeTruthy();
    expect(mounted).toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});
