import { z } from 'zod';
import type { Env } from '@neburyx/ee-ai-runtime';

export const marker = z.literal('SECRET-VALUE');
