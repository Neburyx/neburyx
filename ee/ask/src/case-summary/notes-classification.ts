/**
 * The reviewed classification of the reply of a copy to the AI notes: the exact fields it may hold. It carries counts, the version of the draft and its save state, never a sentence, a citation, a model name or a source value.
 * The notes themselves leave only through the read, which is a delivery with its own event; the copy is refused with the writer down because its attempt event is stored first.
 */
export const COPY_REPLY_FIELDS = ['copied', 'notCopied', 'alreadyCopied', 'version', 'save'] as const;
