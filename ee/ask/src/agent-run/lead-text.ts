import type { AgentRunLead } from '@neburyx/contracts';

export interface LeadTextInput {
  readonly reason: AgentRunLead['reason'];
  /** The elements the viewer may see: a lower bound of the finding's size, or all of it when `exact`. */
  readonly elements: number;
  readonly partial: boolean;
  /** True when the elements shown are the whole finding, read whole: the count is then said as it is. */
  readonly exact?: boolean;
}

const elementsOf = (count: number, exact: boolean): string => `${exact ? '' : 'at least '}${count} element${count === 1 ? '' : 's'}`;

/** The fixed templates, one for each reason: what the elements have in common, never what anyone did or meant. No label of the pack: it is the lead's own field, and nowhere else. */
const TEMPLATES: Readonly<Record<AgentRunLead['reason'], (input: LeadTextInput) => string>> = {
  'repeated-structure': ({ elements, exact }) => `A pattern of the pack matched these elements: ${elementsOf(elements, exact === true)}.`,
  'shared-connection': ({ elements, exact }) => `These elements share a connection: ${elementsOf(elements, exact === true)}.`,
  'connecting-path': ({ elements, exact }) => `A connecting path joins these elements: ${elementsOf(elements, exact === true)}.`,
  cycle: ({ elements, exact }) => `A cycle runs through these elements: ${elementsOf(elements, exact === true)}.`,
  'self-loop': ({ elements, exact }) => `A relationship runs from this element back to itself, a cycle of length 1: ${elementsOf(elements, exact === true)}.`,
  'partly-read': ({ elements, exact }) => `These elements were only partly read: ${elementsOf(elements, exact === true)}.`,
};

const PARTIAL_TEXT = ' Not everything was read, so there may be more.';

/** The sentence of a lead, built from its reason's fixed template and the count of the elements shown, said as a lower bound unless it is the whole finding. */
export const leadTextOf = (input: LeadTextInput): string => TEMPLATES[input.reason](input) + (input.partial ? PARTIAL_TEXT : '');

