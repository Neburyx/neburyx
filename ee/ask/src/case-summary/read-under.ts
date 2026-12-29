import type { ExtensionRequest, SummaryReading } from '@neburyx/contracts';

const sameNames = (read: unknown, now: unknown): boolean => JSON.stringify(read) === JSON.stringify(now);

/** Whether a reading was made under the decision a draft starts under: the same version, hidden types and type names. A reading that says nothing of its decision was not. */
export const readUnderDecision = (reading: SummaryReading, request: Pick<ExtensionRequest, 'hiddenTypes' | 'typeDescriptions'>, sourceId: string, policyVersion: string): boolean => {
  const under = reading.readUnder;
  return under !== undefined && under.policyVersion === policyVersion && sameNames(under.hiddenTypes, request.hiddenTypes?.(sourceId)) && sameNames(under.typeDescriptions, request.typeDescriptions?.(sourceId));
};
