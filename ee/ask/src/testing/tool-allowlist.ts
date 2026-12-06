/**
 * The allowlist of the tools the Assistant may offer a model, written out by name and in one place. It is data on purpose: a tool added to the registry, or by a framework upgrade, is not on it until a person
 * puts it here, which is what the guard test is for. The intents are those of the fixture folder of the test rig; the pattern key is the one the rig's saved pattern gets.
 */
const TEMPLATE_TOOL_NAMES = ['entity', 'degree-preview', 'expand', 'shared-attribute', 'linked-entities', 'derived-rule-run', 'derived-edge-support', 'search', 'shortest-paths'] as const;
const FIXTURE_INTENT_NAMES = ['byId', 'shared'] as const;
const FIXTURE_PATTERN_KEYS = ['pat_1'] as const;
const FIXED_TOOL_NAMES = ['view', 'ai-notes', 'ai-summary', 'typology', 'answer'] as const;

export const ALLOWED_TOOL_NAMES: readonly string[] = [...TEMPLATE_TOOL_NAMES, ...FIXTURE_INTENT_NAMES, ...FIXTURE_PATTERN_KEYS, ...FIXED_TOOL_NAMES];

/** The allowlist of a turn that offers starter tools: the names above plus the names the dispatch offers (the application offers `get_elements`), each written out by the test that offers it. A starter tool not named here is extra, as any other. */
export const allowedToolNames = (starter: readonly string[] = []): readonly string[] => [...ALLOWED_TOOL_NAMES, ...starter];

/** The analysis tools the host dispatch may offer, by name: the four starter analyses and no other. A fifth is not on it until a person writes it here. */
export const ANALYSIS_TOOL_NAMES: readonly string[] = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'];
