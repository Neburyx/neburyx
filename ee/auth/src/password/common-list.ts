const MIN_CODE_POINTS = 12;

/** An address with a domain, such as name@example.org; "word@123" is a password, not an address. */
const EMAIL_ADDRESS = /@[^\s@]*\.[a-z]{2,}/;
/** A link or a domain name, which can name a person or their site. */
const LINK = /:\/\/|\/\/|www\.|[a-z0-9-]\.(?:com|net|org|info|biz|ru|ua|uk|de|fr|it|in|cn|br|pl|es|nl|mx)(?![a-z0-9])/;
/** Lists made from leaked data carry some entries as hexadecimal text, which would hide what they hold. */
const HEX_TEXT = /^\$hex\[/;
const SEPARATORS_IN_NUMBERS = /(?<=\d)[\s.()+-]+(?=\d)/g;
const DIGIT_RUNS = /\d+/g;
/** A telephone number with its area or country code. */
const PHONE_DIGITS = { min: 10, max: 15 };

/** Three keys in a line on a number pad, either way. */
const KEYPAD_LINES = new Set(['123', '456', '789', '147', '258', '369', '159', '357'].flatMap((line) => [line, [...line].reverse().join('')]));

/** Whether a run of digits is a sequence, a repeat, made of a few digits or of keypad lines, as typed patterns are and telephone numbers rarely are. */
function isPattern(digits: string): boolean {
  if (new Set(digits).size <= 3) return true;
  if ((digits.match(/.{3}/g) ?? []).join('') === digits && (digits.match(/.{3}/g) ?? []).every((triple) => KEYPAD_LINES.has(triple))) return true;
  // one digit in every second place, as in 01 02 03
  if ([0, 1].some((start) => new Set([...digits].filter((_, index) => index % 2 === start)).size === 1)) return true;
  if (/^(\d+?)\1+\d{0,2}$/.test(digits)) return true;
  let steps = 0;
  for (let index = 1; index < digits.length; index += 1) {
    const difference = Math.abs(Number(digits[index]) - Number(digits[index - 1]));
    if (difference <= 1 || difference === 9) steps += 1;
  }
  return steps * 10 >= (digits.length - 1) * 6;
}

function holdsPhoneNumber(entry: string): boolean {
  const runs = entry.replace(SEPARATORS_IN_NUMBERS, '').match(DIGIT_RUNS) ?? [];
  return runs.some((run) => run.length >= PHONE_DIGITS.min && run.length <= PHONE_DIGITS.max && !isPattern(run));
}

/** Whether an entry has the shape of somebody's personal data; such an entry is never shipped. */
export function looksPersonal(entry: string): boolean {
  return EMAIL_ADDRESS.test(entry) || LINK.test(entry) || HEX_TEXT.test(entry) || holdsPhoneNumber(entry);
}

/** The shipped form of a source list: NFC and lower case, long enough to matter, nothing personal, no repeats, in the source's order. */
export function shippedEntries(source: string): readonly string[] {
  const entries = source.split(/\r?\n/).map((line) => line.normalize('NFC').toLowerCase());
  return [...new Set(entries.filter((entry) => [...entry].length >= MIN_CODE_POINTS && !looksPersonal(entry)))];
}
