const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** `412 KB`, `1.2 MB`: the size of a stored pack, in units of 1,024 bytes, one decimal from a megabyte up. */
export function packSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const megabytes = bytes / (1024 * 1024);
  return megabytes < 1024 ? `${(Math.round(megabytes * 10) / 10).toFixed(1).replace(/\.0$/, '')} MB` : `${(Math.round((megabytes / 1024) * 10) / 10).toFixed(1).replace(/\.0$/, '')} GB`;
}

/** `8 Mar 2027` of an ISO-8601 time in UTC; the caller adds the word UTC. */
export function utcDate(iso: string): string {
  const date = new Date(iso);
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()] ?? ''} ${date.getUTCFullYear()}`;
}
