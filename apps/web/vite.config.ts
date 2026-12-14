import { readFileSync } from 'node:fs';
import { get } from 'node:http';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const api = process.env['NEBURYX_DEV_API_URL'];
// The host the browser used is kept: where people sign in over http, the API accepts only the name of its own public address.
const toApi = { target: api ?? '', changeOrigin: false };
const proxy: Record<string, typeof toApi> = api === undefined ? {} : { '/v1': toApi, '/healthz': toApi, '/readyz': toApi };

/** The fonts and icons in the build carry licences that must travel with them. */
const thirdPartyNotices: Plugin = {
  name: 'third-party-notices',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY-NOTICES.md', source: readFileSync(new URL('../../THIRD-PARTY-NOTICES.md', import.meta.url), 'utf8') });
  },
};

/** The API's own entry page, or nothing where it cannot be read. `fetch` is not used: in some Node versions it can throw out of reach of a catch. */
function entryPageFrom(apiUrl: string): Promise<string> {
  return new Promise((resolve) => {
    const request = get(`${apiUrl}/`, { timeout: 2000 }, (response) => {
      let body = '';
      response.on('data', (chunk: Buffer) => (body += chunk.toString()));
      response.on('end', () => resolve(body));
      response.on('error', () => resolve(''));
      response.on('close', () => resolve(body));
    });
    request.on('timeout', () => request.destroy());
    request.on('error', () => resolve(''));
  });
}

/**
 * The API marks the entry page it serves where people sign in; the dev server's page gets the same mark, so the app keeps its reads back there too.
 * The mark is read from that page, which the API answers to any host name, unlike its sign-in facts.
 */
const signInMark: Plugin = {
  name: 'sign-in-mark',
  apply: 'serve',
  async transformIndexHtml() {
    if (api === undefined) return [];
    // an API that is not up yet leaves the page unmarked until the next load
    const mode = /<meta name="neburyx-identity" content="(user_based|sso)"/.exec(await entryPageFrom(api))?.[1];
    return mode === undefined ? [] : [{ tag: 'meta', attrs: { name: 'neburyx-identity', content: mode }, injectTo: 'head' as const }];
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [react(), thirdPartyNotices, signInMark],
  define: { __DEV_TOOLS__: JSON.stringify(mode !== 'production') },
  server: { host: '127.0.0.1', proxy },
}));
