import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { heldRecord, TAGS, under } from './held-kit.js';
import { keepReply, useKept } from './kept.js';

async function harness({ restricted = true } = {}) {
  const state = createClientState();
  state.bindSource('a');
  const record = heldRecord(state, { restricted });
  await record.readAgain();
  const readAgain = vi.fn();
  const first = keepReply('a', under({ text: 'first' }, TAGS));
  const hook = renderHook(({ held }) => useKept(state, held, readAgain), { initialProps: { held: first } });
  await act(async () => undefined);
  const lose = async (): Promise<void> => {
    record.fail();
    await act(() => record.readAgain());
  };
  const recover = async (): Promise<void> => {
    record.restore();
    await act(() => record.readAgain());
  };
  return { state, record, readAgain, hook, held: first, lose, recover };
}

describe('a reply the server keeps, covered for a time', () => {
  it('is not drawn again where a type is restricted until the server has answered anew', async () => {
    const h = await harness();
    expect(h.hook.result.current.content).toBeDefined();
    await h.lose();
    expect(h.hook.result.current.content).toBeUndefined();
    await h.recover();
    expect(h.hook.result.current.content).toBeUndefined();
    expect(h.hook.result.current.withheld).toBe('unchecked');
    expect(h.readAgain).toHaveBeenCalled();
    h.hook.rerender({ held: keepReply('a', under({ text: 'second' }, TAGS)) });
    expect(h.hook.result.current.content).toEqual(under({ text: 'second' }, TAGS));
  });

  it('is drawn again as it was where no type is restricted', async () => {
    const h = await harness({ restricted: false });
    await h.lose();
    await h.recover();
    expect(h.hook.result.current.content).toEqual(under({ text: 'first' }, TAGS));
    expect(h.readAgain).not.toHaveBeenCalled();
  });
});

describe('a reply the server keeps, left and shown again', () => {
  const other = () => keepReply('a', under({ text: 'other' }, TAGS));

  it('is read again where a type is restricted, though nothing was ever covered', async () => {
    const h = await harness();
    expect(h.hook.result.current.content).toBeDefined();
    h.hook.unmount();
    const readAgain = vi.fn();
    const again = renderHook(() => useKept(h.state, h.held, readAgain));
    expect(again.result.current.content).toBeUndefined();
    expect(readAgain).toHaveBeenCalled();
  });

  it('is read again when another place is given it after the first stopped showing it', async () => {
    const h = await harness();
    h.hook.rerender({ held: other() });
    h.hook.rerender({ held: h.held });
    expect(h.hook.result.current.content).toBeUndefined();
    expect(h.readAgain).toHaveBeenCalled();
  });

  it('is shown by two places at once without being read again', async () => {
    const h = await harness();
    const second = renderHook(() => useKept(h.state, h.held, h.readAgain));
    expect(second.result.current.content).toBeDefined();
    expect(h.hook.result.current.content).toBeDefined();
    expect(h.readAgain).not.toHaveBeenCalled();
  });

  it('is drawn again as it was where no type is restricted', async () => {
    const h = await harness({ restricted: false });
    h.hook.unmount();
    const again = renderHook(() => useKept(h.state, h.held, h.readAgain));
    expect(again.result.current.content).toBeDefined();
    expect(h.readAgain).not.toHaveBeenCalled();
  });
});
