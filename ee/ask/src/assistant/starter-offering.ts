import { TEMPLATE_TOOL_LIST } from './tool-templates.js';

/** What a starter read tool reads: an element read by references (no product tool runs it), or the catalog template the gate runs for it. */
export type StarterRead = { readonly kind: 'elements' } | { readonly kind: 'template'; readonly template: string };

/**
 * The starter read tools of agent mode, each with the gate read it makes. Two tools are twins when they run the same gate service with the same meaning of parameters: a starter tool that runs a catalog template has the
 * template tool of that template as its twin. The Assistant keeps its product tools and is offered no starter tool, so a twin pair is never offered twice; `get_elements` runs an element read that no product tool runs
 * (`entity` runs another template, `view` reads the current view), so it has no twin and is agent mode's only.
 */
export const STARTER_READS: readonly { readonly name: string; readonly read: StarterRead }[] = [
  { name: 'get_elements', read: { kind: 'elements' } },
  { name: 'search_entities', read: { kind: 'template', template: 'search' } },
  { name: 'expand', read: { kind: 'template', template: 'expand' } },
];

/** The product (template) tools that run the same gate read as a starter tool. */
export function twinsOf(starter: { readonly read: StarterRead }): readonly string[] {
  const { read } = starter;
  return read.kind === 'template' ? TEMPLATE_TOOL_LIST.filter((tool) => tool.template === read.template).map((tool) => tool.name) : [];
}

/** The table of each starter tool with its twins, derived from the rule above. */
export const STARTER_TWINS: readonly { readonly starter: string; readonly twins: readonly string[] }[] = STARTER_READS.map((starter) => ({ starter: starter.name, twins: twinsOf(starter) }));

/**
 * What is wrong with a list of tool names offered to the Assistant: a starter tool that is not also the name of its twin (the Assistant is offered the product tool, never the starter one), and a pair offered under two names.
 * A starter tool whose name is its twin's (`expand`) is the product tool in the Assistant's list: the name rule of the dispatch decides which implementation runs where a list holds both.
 */
export function offeredTwiceFailures(names: readonly string[]): string[] {
  const failures: string[] = [];
  const offered = new Set(names);
  for (const { starter, twins } of STARTER_TWINS) {
    if (offered.has(starter) && !twins.includes(starter)) failures.push(`the starter tool "${starter}" is offered to the Assistant`);
    for (const twin of twins) if (twin !== starter && offered.has(starter) && offered.has(twin)) failures.push(`"${starter}" and its twin "${twin}" are both offered`);
  }
  return failures;
}
