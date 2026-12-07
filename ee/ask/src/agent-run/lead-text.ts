import type { AgentRunLead } from '@neburyx/contracts';

export interface LeadTextInput {
  readonly reason: AgentRunLead['reason'];
  /** The elements the viewer may see: a lower bound of the finding's size. */
  readonly elements: number;
  readonly partial: boolean;
}

const elementsOf = (count: number): string => (count === 1 ? 'at least 1 element' : `at least ${count} elements`);

/** The fixed templates, one for each reason: what the elements have in common, never what anyone did or meant. No label of the pack: it is the lead's own field, and nowhere else. */
const TEMPLATES: Readonly<Record<AgentRunLead['reason'], (input: LeadTextInput) => string>> = {
  'repeated-structure': ({ elements }) => `A pattern of the pack matched these elements: ${elementsOf(elements)}.`,
  'shared-connection': ({ elements }) => `These elements share a connection: ${elementsOf(elements)}.`,
  'connecting-path': ({ elements }) => `A connecting path joins these elements: ${elementsOf(elements)}.`,
  'partly-read': ({ elements }) => `These elements were only partly read: ${elementsOf(elements)}.`,
};

const PARTIAL_TEXT = ' Not everything was read, so there may be more.';

/** The sentence of a lead, built from its reason's fixed template and the count of the elements shown. */
export const leadTextOf = (input: LeadTextInput): string => TEMPLATES[input.reason](input) + (input.partial ? PARTIAL_TEXT : '');

