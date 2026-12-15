import { useEffect, useId, useRef, type ClipboardEvent, type KeyboardEvent } from 'react';
import { FieldError } from './auth-page.js';
import { SIGN_IN_COPY } from './copy.js';

const CODE_LENGTH = 6;
export const NO_DIGITS: readonly string[] = Array.from({ length: CODE_LENGTH }, () => '');

/** What one change of a box brought: a whole code as it is, else what was added to the digit that was there. */
const typedIn = (value: string, digit: string): string => (digit === '' || value.replace(/\D/g, '').length >= CODE_LENGTH ? value : value.replace(digit, '') || value);

export interface CodeBoxesProps {
  /** One entry for each box, empty where nothing was typed. */
  readonly digits: readonly string[];
  readonly onChange: (digits: readonly string[]) => void;
  /** A submit found boxes empty. */
  readonly incomplete: boolean;
  /** The text that says which code is meant, where the page has one. */
  readonly describedBy?: string | undefined;
  /** What is wrong with the code; it is said under the boxes, and they are marked. */
  readonly error?: string | undefined;
  /** What the boxes are called, where the page words it its own way. */
  readonly label?: string;
  /** Whether the first box takes the focus as it appears; `false` where a field before it does. */
  readonly focusFirst?: boolean;
}

/** Six boxes of one digit that read as one code. Typing moves on, a whole code pasted or filled in anywhere fills them all, and Backspace in an empty box goes back. */
export function CodeBoxes({ digits, onChange, incomplete, describedBy, error, label = SIGN_IN_COPY.codeLabel, focusFirst = true }: CodeBoxesProps) {
  const errorId = useId();
  const boxes = useRef<(HTMLInputElement | null)[]>([]);
  useEffect(() => {
    if (focusFirst) boxes.current[0]?.focus();
  }, [focusFirst]);
  const focus = (index: number) => boxes.current[Math.min(Math.max(index, 0), CODE_LENGTH - 1)]?.focus();
  const put = (from: number, given: string) => onChange(digits.map((digit, index) => (index >= from && index < from + given.length ? (given[index - from] ?? '') : digit)));

  const write = (index: number, text: string): void => {
    const typed = text.replace(/\D/g, '');
    if (typed === '') {
      if (text === '') onChange(digits.map((digit, at) => (at === index ? '' : digit)));
      return;
    }
    const from = typed.length >= CODE_LENGTH ? 0 : index;
    const given = typed.slice(0, CODE_LENGTH - from);
    put(from, given);
    focus(from + given.length);
  };
  const paste = (index: number, event: ClipboardEvent<HTMLInputElement>): void => {
    event.preventDefault();
    write(index, event.clipboardData.getData('text'));
  };
  const key = (index: number, event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Backspace' && digits[index] === '' && index > 0) {
      event.preventDefault();
      onChange(digits.map((digit, at) => (at === index - 1 ? '' : digit)));
      focus(index - 1);
    }
  };

  return (
    <fieldset className="auth-code">
      <legend className="auth-label">{label}</legend>
      <div className="auth-code-boxes">
        {digits.map((digit, index) => (
          <input
            // the boxes are places, not values: their order never changes
            key={index}
            ref={(element) => void (boxes.current[index] = element)}
            aria-label={SIGN_IN_COPY.digit(index + 1)}
            aria-describedby={index === 0 ? [describedBy, error === undefined ? undefined : errorId].filter(Boolean).join(' ') || undefined : undefined}
            aria-invalid={incomplete ? digit === '' || undefined : error !== undefined || undefined}
            required
            inputMode="numeric"
            autoComplete={index === 0 ? 'one-time-code' : 'off'}
            placeholder="·"
            value={digit}
            onChange={(event) => write(index, typedIn(event.target.value, digit))}
            onPaste={(event) => paste(index, event)}
            onKeyDown={(event) => key(index, event)}
            onFocus={(event) => event.target.select()}
          />
        ))}
      </div>
      <FieldError id={errorId} text={error} />
    </fieldset>
  );
}
