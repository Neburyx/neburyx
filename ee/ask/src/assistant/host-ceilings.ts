import { PATHS_HOPS_MAX } from '@neburyx/contracts';
import type { CeilingLimits, HostCeilings } from '@neburyx/ee-assistant-agent';
import { ASSISTANT_VARIABLES, RANGES, type AssistantSettings } from './settings.js';

/** The ceilings of a turn from the assistant's settings: the reads a turn may make are the steps it may take, each over at most the pages one read follows, and the rows are those the source allows. */
export function ceilingsOf(settings: AssistantSettings, rowsAllowed?: number): HostCeilings {
  return {
    steps: settings.maxSteps,
    reads: settings.maxSteps * settings.maxPages,
    pages: settings.maxPages,
    concurrentReads: settings.concurrentReads,
    references: settings.maxReferences,
    hops: PATHS_HOPS_MAX,
    ...(rowsAllowed === undefined ? {} : { rows: rowsAllowed }),
  };
}

/** The names of the settings the ceilings come from and the highest value each may hold. */
export const CEILING_LIMITS: CeilingLimits = {
  steps: { setting: ASSISTANT_VARIABLES.maxSteps, max: RANGES.maxSteps.max },
  pages: { setting: ASSISTANT_VARIABLES.maxPages, max: RANGES.maxPages.max },
  references: { setting: ASSISTANT_VARIABLES.maxReferences, max: RANGES.maxReferences.max },
  concurrentReads: { setting: ASSISTANT_VARIABLES.concurrentReads, max: RANGES.concurrentReads.max },
  hops: { setting: 'the path-hop maximum', max: PATHS_HOPS_MAX },
  rows: { setting: ASSISTANT_VARIABLES.maxRows },
};
