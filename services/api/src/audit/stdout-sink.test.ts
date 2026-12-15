import { PassThrough } from 'node:stream';
import type { AuditEvent } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { VALUE_BYTES_DEFAULT } from '../mapping/budgets.js';
import { createStdoutSink } from './stdout-sink.js';

const event = (action: string, extra: Partial<AuditEvent> = {}): AuditEvent => ({ actorId: 'u-1', actorRole: 'investigator', action, result: 'success', traceId: 'tr-1', ...extra });
const CLOCK = () => new Date('2026-11-17T10:00:00.000Z');

function capture(fail = false) {
  const lines: string[] = [];
  return { lines, write: (text: string, done: (error?: Error | null) => void) => (lines.push(text), done(fail ? new Error('EPIPE') : null)) };
}

describe('the stdout sink', () => {
  it('writes one line of JSON for each event, with the event\'s fields and the time it was written, in the order recorded', async () => {
    const out = capture();
    const sink = createStdoutSink({ write: out.write, clock: CLOCK });
    await sink.record(event('graph.expand', { sourceId: 's-1', investigationId: 'i-1', resourceType: 'entity', resourceRef: 'widget:W-1', detail: { counts: { nodes: 2, edges: 1, missing: 0 } } as never }));
    await sink.record(event('graph.path'));
    expect(out.lines).toHaveLength(2);
    expect(out.lines.every((line) => line.endsWith('\n') && line.indexOf('\n') === line.length - 1)).toBe(true);
    expect(JSON.parse(out.lines[0] ?? '')).toEqual({ at: '2026-11-17T10:00:00.000Z', actorId: 'u-1', actorRole: 'investigator', action: 'graph.expand', result: 'success', sourceId: 's-1', investigationId: 'i-1', resourceType: 'entity', resourceRef: 'widget:W-1', traceId: 'tr-1', detail: { counts: { nodes: 2, edges: 1, missing: 0 } } });
    expect(JSON.parse(out.lines[1] ?? '').action).toBe('graph.path');
  });

  it('keeps a newline inside a value on its line, because JSON escapes it', async () => {
    const out = capture();
    await createStdoutSink({ write: out.write, clock: CLOCK }).record(event('a', { resourceRef: 'line one\nline two' }));
    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]?.split('\n')).toHaveLength(2);
    expect(JSON.parse(out.lines[0] ?? '').resourceRef).toBe('line one\nline two');
  });

  it('refuses a detail outside the known shapes, as the store does, and writes nothing', async () => {
    const out = capture();
    await expect(createStdoutSink({ write: out.write, clock: CLOCK }).record(event('a', { detail: { prompt: 'CANARY text' } as never }))).rejects.toThrow('not one of the known shapes');
    expect(out.lines).toEqual([]);
  });

  it('writes a client address under the one action that may hold it, and under no other', async () => {
    const out = capture();
    const sink = createStdoutSink({ write: out.write, clock: CLOCK });
    const detail = { clientAddress: '192.0.2.1' } as const;

    await sink.record(event('auth.break_glass.signin', { detail }));
    await expect(sink.record(event('auth.signin', { detail }))).rejects.toThrow('not one of the known shapes');

    expect(out.lines).toHaveLength(1);
    expect(out.lines[0]).toContain('192.0.2.1');
  });

  it('fails the write, with a fixed message and no value, when standard output cannot be written', async () => {
    const out = capture(true);
    const failure = createStdoutSink({ write: out.write, clock: CLOCK }).record(event('a', { resourceRef: 'CANARY' }));
    await expect(failure).rejects.toThrow('the audit line could not be written');
    await expect(failure).rejects.not.toThrow('CANARY');
  });
});

describe('a stream that fails', () => {
  it('fails the copy with the fixed message and does not raise an error event that nothing listens to', async () => {
    const stream = new PassThrough();
    const sink = createStdoutSink({ stream });
    stream.destroy();
    await expect(sink.record(event('entity.load'))).rejects.toThrow('the audit line could not be written');
  });
});

describe('the detail of a read that cut values at the bound', () => {
  it('is written as it is, alone or inside the detail of a file query', async () => {
    const out = capture();
    const sink = createStdoutSink({ write: out.write, clock: CLOCK });
    const cut = { values: 3, limit: VALUE_BYTES_DEFAULT };
    const queryHash = 'a'.repeat(64);
    await sink.record(event('gate.read', { detail: { cut } }));
    await sink.record(event('ask.file_query', { detail: { fileQuery: { intent: 'who-knows', queryHash, cut } } }));
    expect(out.lines.map((line) => (JSON.parse(line) as { detail: unknown }).detail)).toEqual([{ cut }, { fileQuery: { intent: 'who-knows', queryHash, cut } }]);
  });

  it('is refused with a key the shape does not name, or a value in place of a count', async () => {
    const out = capture();
    const sink = createStdoutSink({ write: out.write, clock: CLOCK });
    await expect(sink.record(event('a', { detail: { cut: { values: 3, limit: VALUE_BYTES_DEFAULT, key: 'note' } } as never }))).rejects.toThrow('not one of the known shapes');
    await expect(sink.record(event('a', { detail: { fileQuery: { cut: { values: 'CANARY', limit: VALUE_BYTES_DEFAULT } } } as never }))).rejects.toThrow('not one of the known shapes');
    expect(out.lines).toEqual([]);
  });
});
