/** What one tab or window of the browser tells the others of who is signed in. */
export type SessionNews = { readonly kind: 'signed-out' } | { readonly kind: 'person' | 'renewed'; readonly principalId: string };

export interface SessionChannel {
  tell(news: SessionNews): void;
  /** Hears the other tabs, never this one; the returned function stops listening. */
  hear(listener: (news: SessionNews) => void): () => void;
}

export interface BroadcastLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
}

const NAME = 'neburyx-session';

export function readNews(data: unknown): SessionNews | undefined {
  if (typeof data !== 'object' || data === null) return undefined;
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(data));
  if (record['kind'] === 'signed-out') return { kind: 'signed-out' };
  const principalId = record['principalId'];
  const kind = record['kind'];
  return (kind === 'person' || kind === 'renewed') && typeof principalId === 'string' ? { kind, principalId } : undefined;
}

function browserChannel(): BroadcastLike | undefined {
  if (typeof BroadcastChannel === 'undefined') return undefined;
  try {
    // the browser's event is a MessageEvent, of which this module reads `data` only
    return new BroadcastChannel(NAME) as unknown as BroadcastLike;
  } catch {
    return undefined;
  }
}

export function createSessionChannel(channel: BroadcastLike | undefined): SessionChannel {
  const listeners = new Set<(news: SessionNews) => void>();
  if (channel !== undefined) {
    channel.onmessage = (event) => {
      const news = readNews(event.data);
      if (news !== undefined) for (const listener of [...listeners]) listener(news);
    };
  }
  return {
    tell: (news) => channel?.postMessage(news),
    hear(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

let held: SessionChannel | undefined;

/** One channel for the window, so a tab never hears its own news. */
export function sessionChannel(): SessionChannel {
  held ??= createSessionChannel(browserChannel());
  return held;
}
