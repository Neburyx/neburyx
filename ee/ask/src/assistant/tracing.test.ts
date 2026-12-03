import { afterAll, describe, expect, it } from 'vitest';
import { removeAskFolders } from '../testing/ask-folder.js';
import { OPERATOR, recordRequests, sent, turnWith } from '../testing/tracing-turn.js';

afterAll(removeAskFolders);
recordRequests();

describe('an assistant turn that sends no trace', () => {
  it('makes no request to any host, with the setting off, though the variables are set', async () => {
    await turnWith(OPERATOR, false);
    expect(sent).toEqual([]);
  });

  it('makes none when the variables are set after the start, with the setting off', async () => {
    await turnWith(OPERATOR, false, 'after');
    expect(sent).toEqual([]);
  });

  it('makes none when the setting is on but the operator has set no variables', async () => {
    await turnWith({}, true);
    expect(sent).toEqual([]);
  });

  it('makes none when the setting is on and the endpoint is not set, whatever else is', async () => {
    const { LANGSMITH_ENDPOINT: _endpoint, ...withoutEndpoint } = OPERATOR;
    await turnWith(withoutEndpoint, true);
    expect(sent).toEqual([]);
  });

  it('makes none when only the older LANGCHAIN_* names are set, even with the setting on', async () => {
    await turnWith({ LANGCHAIN_TRACING_V2: 'true', LANGCHAIN_API_KEY: 'lc-test-key', LANGCHAIN_ENDPOINT: 'https://api.smith.langchain.com' }, true);
    expect(sent).toEqual([]);
  });
});
