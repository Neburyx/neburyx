const grouped = (value: number): string => value.toLocaleString('en-US');

/** A count of bytes as the exact number, with thousands separators. */
export const bytesText = (bytes: number): string => `${grouped(bytes)} ${bytes === 1 ? 'byte' : 'bytes'}`;

/** A configured time: whole seconds only when it is exactly that many, otherwise the exact milliseconds. */
export function durationText(milliseconds: number): string {
  if (milliseconds % 1000 === 0) {
    const seconds = milliseconds / 1000;
    return `${grouped(seconds)} ${seconds === 1 ? 'second' : 'seconds'}`;
  }
  return `${grouped(milliseconds)} milliseconds`;
}
