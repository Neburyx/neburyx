import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { MESSAGE } from '../testing/assistant-rig.js';
import { OPERATOR, recordRequests, sent, turnWith } from '../testing/tracing-turn.js';

afterAll(removeAskFolders);
recordRequests();

// its own file, so that no earlier turn has made the stack's trace client: the client is made once, from the environment of the first run that traces
describe('an assistant turn with the opt-in', () => {
  it('uploads the trace, with the question in it, to the endpoint the operator named and to no other host; the control that shows the cases of the other file could have failed', async () => {
    await turnWith(OPERATOR, true);
    expect(sent.filter((request) => request.body.includes(MESSAGE)).length).toBeGreaterThan(0);
    expect(new Set(sent.map((request) => request.host))).toEqual(new Set(['tracing.example.test']));
  });

  it('carries the application\'s own result of an accepted answer in the trace, never the library\'s acceptance text', async () => {
    await turnWith(OPERATOR, true);
    const bodies = sent.map((request) => request.body).join('\n');
    expect(bodies).toContain('Checked: all 1 sentences kept');
    expect(bodies).not.toContain('Checked.');
  });
});
