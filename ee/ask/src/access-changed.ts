/** Whether an error is the refusal of work made under another access than it started with: the gate's own (the application's error) or the extension's. */
export function isAccessChanged(error: unknown): boolean {
  const held = typeof error === 'object' && error !== null ? (error as { readonly code?: unknown; readonly reason?: unknown; readonly details?: { readonly reason?: unknown } }) : undefined;
  return held?.code === 'CONFLICT' && (held.details?.reason ?? held.reason) === 'read-access-changed';
}
