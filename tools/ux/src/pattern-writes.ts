const SAVED = /^\/v1\/patterns\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COPY = /^\/v1\/patterns\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/copy$/;

/** Whether a request would save, change, delete or copy a saved pattern; a preview, a check and a run are sent with POST too and change nothing. */
export function isPatternWrite(method: string, pathname: string): boolean {
  if (method === 'POST') return pathname === '/v1/patterns' || COPY.test(pathname);
  return (method === 'PUT' || method === 'DELETE') && SAVED.test(pathname);
}
