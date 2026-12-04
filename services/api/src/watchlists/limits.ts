export const APPROVAL_FILE_NAME = 'approved-lists.yaml';
/** A list of 100000 entries of synthetic names measured 11.3 MB; the limit leaves room for longer values and is checked before a file is read. */
export const MAX_LIST_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_APPROVAL_FILE_BYTES = 64 * 1024;
export const MAX_APPROVED_LISTS = 16;
