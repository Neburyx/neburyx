import type { AgentRunStatusResponse } from '@neburyx/contracts';
import { formatNumber } from '../workspace/scope-text.js';

type AgentCount = NonNullable<AgentRunStatusResponse['steps'][number]['count']>;

/** A count of the run with its unit, if any, and its label beside the number; no number for a count whose quality is unknown. */
export function agentCountText(count: AgentCount, unit?: string): string {
  const figure = (value: number): string => (unit === undefined ? formatNumber(value) : `${formatNumber(value)} ${unit}`);
  switch (count.quality) {
    case 'exact':
      return `${figure(count.value)} · exact`;
    case 'estimated':
      return `~${figure(count.value)} (estimated)`;
    case 'lowerBound':
      return `≥ ${figure(count.value)} · lower bound`;
    case 'unknown':
      return 'not known';
    default: {
      const unreachable: never = count;
      return unreachable;
    }
  }
}
