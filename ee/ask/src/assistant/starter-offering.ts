import { TEMPLATE_TOOL_LIST } from './tool-templates.js';

/** What a starter read tool reads: an element read by references (no product tool runs it), or the catalog template the gate runs for it. */
export type StarterRead = { readonly kind: 'elements' } | { readonly kind: 'template'; readonly template: string };

/**
 * The starter read tools of agent mode, each with the gate read it makes. Two tools are twins when they run the same gate service with the same meaning of parameters: a starter tool that runs a catalog template has the
 * template tool of that template as its twin. The Assistant keeps its product tools and is offered no starter tool that has a twin, so a twin pair is never offered twice; `find_paths` runs the template of the product tool `shortest-paths`, so the Assistant is offered `shortest-paths` and agent mode `find_paths`; `get_elements` runs an element read that no product tool runs
 * (`entity` runs another template, `view` reads the current view), so it has no twin; the Assistant is offered it too (`ASSISTANT_STARTER_TOOLS`), by keys.
 */
export const STARTER_READS: readonly { readonly name: string; readonly read: StarterRead }[] = [
  { name: 'get_elements', read: { kind: 'elements' } },
  { name: 'search_entities', read: { kind: 'template', template: 'search' } },
  { name: 'expand', read: { kind: 'template', template: 'expand' } },
  { name: 'find_paths', read: { kind: 'template', template: 'shortest-paths' } },
];

/** The starter tools the Assistant is offered beside its product tools: a read with no twin, by the keys of its latest lines. Every other starter tool stays agent mode's. */
const ASSISTANT_STARTER_TOOLS: readonly string[] = ['get_elements'];

/** The product (template) tools that run the same gate read as a starter tool. */
export function twinsOf(starter: { readonly read: StarterRead }): readonly string[] {
  const { read } = starter;
  return read.kind === 'template' ? TEMPLATE_TOOL_LIST.filter((tool) => tool.template === read.template).map((tool) => tool.name) : [];
}

/** The table of each starter tool with its twins, derived from the rule above. */
export const STARTER_TWINS: readonly { readonly starter: string; readonly twins: readonly string[] }[] = STARTER_READS.map((starter) => ({ starter: starter.name, twins: twinsOf(starter) }));

/**
 * What is wrong with a list of tool names offered to the Assistant: a starter tool that has a twin and is not the twin's own name (the product tool is offered, never the starter one), and a pair offered under two names. `get_elements` has no twin and is offered.
 * A starter tool whose name is its twin's (`expand`) is the product tool in the Assistant's list: the name rule of the dispatch decides which implementation runs where a list holds both.
 */
export function offeredTwiceFailures(names: readonly string[]): string[] {
  const failures: string[] = [];
  const offered = new Set(names);
  for (const { starter, twins } of STARTER_TWINS) {
    if (offered.has(starter) && !twins.includes(starter) && !ASSISTANT_STARTER_TOOLS.includes(starter)) failures.push(`the starter tool "${starter}" is offered to the Assistant`);
    for (const twin of twins) if (twin !== starter && offered.has(starter) && offered.has(twin)) failures.push(`"${starter}" and its twin "${twin}" are both offered`);
  }
  return failures;
}

export type OfferMode = 'assistant' | 'agent';

/** A tool a mode is offered, as the host holds it: the name offered, its kind and the one operation it is bound to. */
export interface OfferedTool {
  readonly name: string;
  readonly kind: string;
  readonly operation: string;
}

/** The one path tool each mode is offered and the one operation it is bound to: the product tool runs the gate template, the starter tool its registered operation. */
export const PATH_TOOL_OF_MODE: Readonly<Record<OfferMode, OfferedTool>> = {
  assistant: { name: 'shortest-paths', kind: 'read', operation: 'shortest-paths' },
  agent: { name: 'find_paths', kind: 'read', operation: 'find_paths_between' },
};

const PATH_TOOL_NAMES: readonly string[] = Object.values(PATH_TOOL_OF_MODE).map((tool) => tool.name);

/** What is wrong with the tools a mode is offered as far as paths go: a second path tool, the other mode's path tool, a path tool bound to another operation or of another kind, or one offered twice. */
export function pathToolFailures(mode: OfferMode, offered: readonly OfferedTool[]): string[] {
  const expected = PATH_TOOL_OF_MODE[mode];
  const paths = offered.filter((tool) => PATH_TOOL_NAMES.includes(tool.name));
  const failures: string[] = [];
  if (paths.length > 1) failures.push(`${mode} mode is offered more than one path tool: ${paths.map((tool) => tool.name).join(', ')}`);
  for (const tool of paths) {
    if (tool.name !== expected.name) failures.push(`${mode} mode is offered "${tool.name}", which is the other mode's path tool`);
    else if (tool.operation !== expected.operation || tool.kind !== expected.kind) failures.push(`"${tool.name}" is bound to ${tool.kind} ${tool.operation}, not ${expected.kind} ${expected.operation}`);
  }
  return failures;
}
