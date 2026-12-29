import { ASSISTANT_LAST_CALL_SENTENCE, ASSISTANT_POINTER_SENTENCES, type StoredAnswer } from '@neburyx/contracts';

/** The server's fixed sentences that a turn stored before they were marked can be told from: they are the same text each time. */
const SERVER_SENTENCES: ReadonlySet<string> = new Set([...Object.values(ASSISTANT_POINTER_SENTENCES), ASSISTANT_LAST_CALL_SENTENCE]);

export const isServerSentence = (item: { readonly by?: string; readonly cites: readonly unknown[]; readonly text?: string }): boolean => item.by === 'server' || (item.cites.length === 0 && SERVER_SENTENCES.has(item.text ?? ''));

/** Whether a stored answer holds words the server did not write itself: a model's sentences, list label or table. */
export function holdsModelText(answer: StoredAnswer): boolean {
  return answer.blocks.some((block) => {
    if (block.kind === 'sentences') return block.items.some((sentence) => !isServerSentence(sentence as never));
    if (block.kind === 'list') return block.label !== undefined || block.items.some((sentence) => !isServerSentence(sentence as never));
    if (block.kind === 'refusal') return (block.overview ?? []).some((sentence) => !isServerSentence(sentence as never));
    return block.kind === 'table';
  });
}
