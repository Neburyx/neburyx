import type { ApiFailure } from './client.js';

/** The server refused an AI feature as switched off. */
export const isAiOff = (failure: ApiFailure): boolean => failure.code === 'ACCESS_DENIED' && 'details' in failure && failure.details !== undefined && Object.getOwnPropertyDescriptor(failure.details, 'reason')?.value === 'ai-off';
