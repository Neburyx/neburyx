import { request } from 'node:http';

/** A `GET` whose `Host` is the caller's to choose, which `fetch` does not allow: for a port published under another number. */
export const getUnderHost = (url: string, host: string): Promise<{ readonly status: number; readonly body: string }> =>
  new Promise((resolve, reject) => {
    request(url, { headers: { host } }, (answer) => {
      let body = '';
      answer.setEncoding('utf8').on('data', (part: string) => (body += part));
      answer.on('end', () => resolve({ status: answer.statusCode ?? 0, body }));
    }).on('error', reject).end();
  });
