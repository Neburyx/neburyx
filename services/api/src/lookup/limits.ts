/** The figures of the operator's lookup file. A destination's own limits may be lower than a ceiling and never higher. */
export const MAX_CONFIG_FILE_BYTES = 64 * 1024;
export const MAX_DESTINATIONS = 8;
export const MAX_FIELDS = 12;
export const DEFAULT_TIMEOUT_MS = 10_000;
export const MIN_TIMEOUT_MS = 1_000;
export const MAX_TIMEOUT_MS = 30_000;
export const DEFAULT_RESULT_BYTES = 16 * 1024;
export const MIN_RESULT_BYTES = 256;
export const MAX_RESULT_BYTES = 64 * 1024;
export const MAX_LABEL_LENGTH = 80;
export const MAX_URL_LENGTH = 2048;

export const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const KIND_PATTERN = /^[a-z][a-z0-9-]{0,62}$/;
/** The pattern a parameter name takes: a label the operator chose, never a property name read from data. */
export const PARAMETER_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;
export const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
