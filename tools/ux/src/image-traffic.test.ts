import { describe, expect, it } from 'vitest';
import { offOrigin } from './image-traffic.ts';

const ORIGIN = 'http://127.0.0.1:58000';

describe('the requests of a page of the image', () => {
  it('names a planted request to a model provider and to any other origin', () => {
    const found = offOrigin({ requests: [`${ORIGIN}/v1/me`, 'https://api.anthropic.com/v1/messages', 'https://cdn.example.test/font.woff2'], errors: [] }, ORIGIN);
    expect(found.foreign).toEqual(['https://api.anthropic.com/v1/messages', 'https://cdn.example.test/font.woff2']);
    expect(found.provider).toEqual(['https://api.anthropic.com/v1/messages']);
  });

  it('finds nothing when every request stays on the product origin, data and blob addresses included', () => {
    const found = offOrigin({ requests: [`${ORIGIN}/`, `${ORIGIN}/v1/agent/plan`, 'data:image/png;base64,AA', `blob:${ORIGIN}/0192f000`], errors: [] }, ORIGIN);
    expect(found).toEqual({ foreign: [], provider: [] });
  });
});
