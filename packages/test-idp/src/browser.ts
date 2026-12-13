/** A browser small enough for a test: it keeps the provider's cookies and follows its redirects. */
export interface Journey {
  /** Signs in as a listed person, or cancels, and returns the address the provider sends the browser back to. */
  signIn(authorizationUrl: string, subject: string | null): Promise<string>;
  /** Follows an end-session address, confirms, and returns where the provider sends the browser. */
  signOut(endSessionUrl: string): Promise<string>;
}

const MAX_HOPS = 10;
const REQUEST_TIMEOUT_MS = 5000;

export function testBrowser(issuer: string): Journey {
  const cookies = new Map<string, string>();

  const send = async (url: string, form?: URLSearchParams): Promise<Response> => {
    const response = await fetch(url, {
      method: form === undefined ? 'GET' : 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; ') },
      ...(form === undefined ? {} : { body: form }),
    });
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(';', 1)[0] ?? '';
      const at = pair.indexOf('=');
      const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
      if (value === '') cookies.delete(name);
      else cookies.set(name, value);
    }
    return response;
  };

  /** Follows redirects inside the provider; stops at a page, or at the first address outside it. */
  const follow = async (url: string, form?: URLSearchParams): Promise<{ url: string; page?: string }> => {
    let next = url;
    let body = form;
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      if (new URL(next).origin !== issuer) return { url: next };
      const response = await send(next, body);
      body = undefined;
      const location = response.headers.get('location');
      if (location === null) return { url: next, page: await response.text() };
      await response.body?.cancel();
      next = new URL(location, next).href;
    }
    throw new Error('the provider redirected too often');
  };

  const begin = (url: string): Promise<{ url: string; page?: string }> => {
    if (new URL(url).origin !== issuer) throw new Error('the address is not one of this provider');
    return follow(url);
  };

  const left = (at: { url: string; page?: string }): string => {
    if (at.page !== undefined) throw new Error('the provider did not send the browser back');
    return at.url;
  };

  return {
    signIn: async (authorizationUrl, subject) => {
      let at = await begin(authorizationUrl);
      if (at.page?.includes('name="user"')) at = await follow(at.url, new URLSearchParams(subject === null ? { cancel: 'yes' } : { user: subject }));
      return left(at);
    },
    signOut: async (endSessionUrl) => {
      const asked = await begin(endSessionUrl);
      const action = asked.page?.match(/action="([^"]+)"/)?.[1];
      const token = asked.page?.match(/name="xsrf" value="([^"]+)"/)?.[1];
      if (action === undefined || token === undefined) throw new Error('the provider did not ask to confirm the sign-out');
      return left(await follow(new URL(action, asked.url).href, new URLSearchParams({ xsrf: token, logout: 'yes' })));
    },
  };
}
