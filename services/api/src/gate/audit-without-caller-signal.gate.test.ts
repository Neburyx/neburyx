import { describe, expect, it } from 'vitest';
import type { AuditEvent } from '../seams/seams.js';
import { gateRequest, harness } from '../testing/gate.js';

describe('the event of a read that ran on the source', () => {
  it('is written without the caller\'s signal, and stays written when the caller aborts while the write is pending', async () => {
    const events: AuditEvent[] = [];
    const seen: unknown[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    const { gate } = harness({
      seams: {
        readAudit: {
          record: async (event, options) => {
            seen.push(options);
            await held;
            events.push(event);
          },
        },
      },
    });
    const caller = new AbortController();
    const reading = gate.run(gateRequest({ signal: caller.signal }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    caller.abort();
    release();
    await reading;
    expect(seen).toEqual([undefined]);
    expect(events.map((event) => event.result)).toEqual(['success']);
  });
});
