import { describe, expect, it } from 'vitest';
import { createStdoutSink } from '../../../services/api/src/audit/stdout-sink.js';
import { marked } from '../../../services/api/src/testing/audit-markers.js';
import { CLIENT_ADDRESS, loggedCount, loggedMarked, loggedSince, markedIn, useLogSink } from './marked-events.js';

const signIn = (action: string, result: string, detail: object) => ({ action, result, resource_ref: null, detail });

describe('the search of a stored event for marked values', () => {
  it('reports a marker in any column, in a nested field, in the name of a field and in a column of bytes', () => {
    const event = { action: 'entity.load', resource_ref: marked('reference'), detail: { filters: [{ value: marked('value') }], [marked('name')]: 1 }, added_later: `\\x${Buffer.from(marked('bytes')).toString('hex')}` };
    expect(markedIn(event)).toEqual(['resource_ref', 'detail.filters.0.value', `detail.${marked('name')} (field name)`, 'added_later']);
  });

  it('reports a secret it is told to look for', () => {
    expect(markedIn({ action: 'auth.signin', detail: { reason: 'a synthetic phrase' } }, ['a synthetic phrase'])).toEqual(['detail.reason']);
  });

  it.each(['success', 'refused'])('allows the client address of a sign-in of the break-glass account that was %s', (result) => {
    expect(markedIn(signIn('auth.break_glass.signin', result, { clientAddress: CLIENT_ADDRESS }))).toEqual([]);
  });

  it('allows the address nowhere else: not under another action, in another field or in another column, and no other value in its place', () => {
    expect(markedIn(signIn('auth.signin', 'success', { clientAddress: CLIENT_ADDRESS }))).toEqual(['detail.clientAddress']);
    expect(markedIn(signIn('auth.break_glass.signin', 'success', { clientAddress: CLIENT_ADDRESS, reason: CLIENT_ADDRESS }))).toEqual(['detail.reason']);
    expect(markedIn({ ...signIn('auth.break_glass.signin', 'refused', { clientAddress: CLIENT_ADDRESS }), trace_id: CLIENT_ADDRESS })).toEqual(['trace_id']);
    expect(markedIn(signIn('auth.break_glass.signin', 'refused', { clientAddress: marked('address') }))).toEqual(['detail.clientAddress']);
  });
});

describe('the lines of the log sink', () => {
  useLogSink([]);

  it('are kept as the sink writes them', async () => {
    const before = loggedCount();
    await createStdoutSink().record({ actorId: '00000000-0000-4000-8000-000000000001', actorRole: null, action: 'auth.signout', result: 'success', traceId: 'trace' });
    expect(loggedSince(before)).toEqual(['auth.signout']);
    expect(loggedMarked()).toEqual([]);
  });

  it.each<[string, readonly (string | Buffer)[]]>([
    ['in bytes, after a clean line of the same write', [Buffer.from(`{"at":"x","action":"a.read"}\n{"action":"b.read","detail":{"value":"${marked('second')}"},"at":"x"}\n`)]],
    ['in an event written in two parts', ['{"action":"b.read","detail":{"value":"', `${marked('split')}"}}\n`]],
    ['on a line that is no event', ['{"at":"x","action":"a.read"}\n', `${marked('plain')}\n`]],
    ['on a line with no end', [marked('unended')]],
  ])('are searched %s', (_case, writes) => {
    for (const written of writes) process.stdout.write(written);
    expect(loggedMarked()).toHaveLength(1);
    // ends a line left open, so the next case starts on its own
    process.stdout.write('\n');
    loggedMarked();
  });
});
