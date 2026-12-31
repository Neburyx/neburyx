import { z } from 'zod';

/** What happens to the assistant's chats of an investigation when it is closed or archived. The deployment's variable decides when it is set, else the value saved in the console, else `clear`. */
export const THREAD_RETENTION_KEY = 'retention.assistant_threads';
export const threadRetentionValueSchema = z.enum(['clear', 'keep']);
export type ThreadRetention = z.infer<typeof threadRetentionValueSchema>;
