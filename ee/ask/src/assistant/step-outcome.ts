import type { ProductOutcome } from '@neburyx/ee-assistant-agent';
import type { StepResult } from './tool-step.js';

/** What a step of one of the product's own tools came to, as its event records it: how it ended, the rows the gate returned and how many source reads it made (the typology is the product's own text and reads none). */
export function productOutcomeOf(step: StepResult): ProductOutcome {
  switch (step.status) {
    case 'answered':
      return { outcome: 'ok', rows: step.rows, reads: 1 };
    case 'heavy':
      return { outcome: 'partial', rows: 0, reads: 1 };
    case 'refused':
      return { outcome: 'refused', rows: 0, reads: 0 };
    case 'view':
    case 'ai-notes':
    case 'ai-summary':
      return { outcome: 'ok', rows: step.rows, reads: 1 };
    case 'no-view':
    case 'no-notes':
      return { outcome: 'refused', rows: 0, reads: 0 };
    case 'typology':
      return { outcome: 'ok', rows: 0, reads: 0 };
    case 'no-summary':
      return { outcome: 'failed', rows: 0, reads: 0 };
    default: {
      const unreachable: never = step;
      return unreachable;
    }
  }
}
