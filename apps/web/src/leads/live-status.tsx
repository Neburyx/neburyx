import { useEffect, useState } from 'react';

/** One message for a screen reader: `serial` tells a new message from the last one, also when its words are the same. */
export interface LiveMessage {
  readonly text: string;
  readonly serial: number;
}

export const NO_MESSAGE: LiveMessage = { text: '', serial: 0 };

/** How long the region stays empty before a message is put in, so that a screen reader sees the region change. */
export const LIVE_TEXT_DELAY_MS = 100;

/** A polite status region that is mounted empty and stays mounted; each new message empties it and puts the words in a moment later, so a message is read once and the same words twice are read twice. */
export function LiveStatus({ message }: { readonly message: LiveMessage }) {
  const [shown, setShown] = useState('');
  useEffect(() => {
    setShown('');
    if (message.text === '') return undefined;
    const timer = window.setTimeout(() => setShown(message.text), LIVE_TEXT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [message]);
  return (
    <p className="visually-hidden" role="status">
      {shown}
    </p>
  );
}
