const RUN_VALUES = /(?:tr-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?<=\\?"(?:time|pid)\\?":)\d+/g;

/**
 * The text without what differs from one run to the next: trace and other ids, and the time and process of a log line.
 * A search for a short value, such as a port, would otherwise find it in them by chance.
 */
export const withoutRunValues = (text: string): string => text.replace(RUN_VALUES, '*');
