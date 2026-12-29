import { describe, expect, it } from 'vitest';
import { SCREENING_LINE } from './screenings.js';
import { sentencesOfBlocks, tablesOfBlocks, listsOfBlocks, ASSISTANT_LIST_ITEMS_MAX, ASSISTANT_LIST_LABEL_MAX, ASSISTANT_OVERVIEW_SENTENCES_MAX, ASSISTANT_CHOICE_INVALID_SENTENCE, ASSISTANT_CLARIFICATION_MAX_CANDIDATES, ASSISTANT_CONFIRMATION_INVALID_SENTENCE, ASSISTANT_LIMITS, ASSISTANT_LIMIT_SENTENCES, ASSISTANT_PLAN_MAX_CHARACTERS, ASSISTANT_REFUSAL_CAUSES, ASSISTANT_REFUSAL_SENTENCES, ASSISTANT_SUMMARY_INVALID_SENTENCE, ASSISTANT_VIEW_KEYS_MAX, assistantClarificationQuestion, assistantTurnAnswerSchema, assistantTurnRequestSchema } from './assistant-turn.js';

const body = { sourceId: 'banking', investigationId: 'inv-1', message: 'Which accounts share a device?', viewElementKeys: ['n1', 'n2'] };

describe('the assistant turn request', () => {
  it('accepts a message with the keys of the view and an optional mask', () => {
    expect(assistantTurnRequestSchema.safeParse(body).success).toBe(true);
    expect(assistantTurnRequestSchema.safeParse({ ...body, mask: true }).success).toBe(true);
  });

  it('refuses an unknown member, an empty message and a missing member', () => {
    expect(assistantTurnRequestSchema.safeParse({ ...body, extra: 1 }).success).toBe(false);
    expect(assistantTurnRequestSchema.safeParse({ ...body, message: '' }).success).toBe(false);
    expect(assistantTurnRequestSchema.safeParse({ sourceId: 'banking', investigationId: 'inv-1', message: 'hi' }).success).toBe(false);
    expect(assistantTurnRequestSchema.safeParse({ ...body, investigationId: '' }).success).toBe(false);
  });

  it('accepts 300 keys and refuses 301', () => {
    const keys = (count: number): string[] => Array.from({ length: count }, (_, index) => `k${index}`);
    expect(ASSISTANT_VIEW_KEYS_MAX).toBe(300);
    expect(assistantTurnRequestSchema.safeParse({ ...body, viewElementKeys: keys(300) }).success).toBe(true);
    expect(assistantTurnRequestSchema.safeParse({ ...body, viewElementKeys: keys(301) }).success).toBe(false);
  });
});

describe('the assistant turn request: a message or a continue', () => {
  const asked = { intent: 'shared-devices', entities: { id: 'A-1' }, continueToken: `${'1'.repeat(10)}.${'c'.repeat(64)}.${'a'.repeat(64)}` };
  const base = { sourceId: 'banking', investigationId: 'inv-1', viewElementKeys: [] };

  it('accepts a continue without a message and refuses both, neither and a continue with a bad token', () => {
    expect(assistantTurnRequestSchema.safeParse({ ...base, continue: asked }).success).toBe(true);
    expect(assistantTurnRequestSchema.safeParse({ ...base, continue: asked, message: 'x' }).success).toBe(false);
    expect(assistantTurnRequestSchema.safeParse(base).success).toBe(false);
    expect(assistantTurnRequestSchema.safeParse({ ...base, continue: { ...asked, continueToken: 'nope' } }).success).toBe(false);
  });

  it('is published as four forms that each require one of the members, so a client reading the schema alone refuses all and none', async () => {
    const { buildOpenApiDocument } = await import('./openapi.js');
    const schema = buildOpenApiDocument().components.schemas.AssistantTurnRequest;
    const forms = (schema['anyOf'] ?? schema['oneOf']) as readonly { required?: readonly string[]; additionalProperties?: unknown }[];
    expect(forms).toHaveLength(4);
    expect(forms.map((form) => form.required?.filter((name) => name === 'message' || name === 'continue' || name === 'choice' || name === 'confirmation'))).toEqual([['message'], ['message', 'confirmation'], ['continue'], ['choice']]);
    expect(forms.every((form) => form.additionalProperties === false)).toBe(true);
  });
});

describe('the assistant turn answer: the view route', () => {
  const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
  const view = { status: 'answered', route: 'view', blocks: [{ kind: 'sentences', sentences: [{ text: 'Widget W-1 is here.', cites: ['n1'] }] }], citations: [{ key: 'n1', kind: 'entity', ref }], coverage: { retrieval: '1 shown · 0 not yet retrieved (exact)', summary: 'The draft cites 1 of the 1 shown elements.' }, model: 'claude-sonnet-5-5', calls: 2  };

  it('accepts sentences with the citations they name, the model and the calls', () => {
    expect(assistantTurnAnswerSchema.safeParse(view).success).toBe(true);
  });

  it('accepts the answer meaning with described types, a fixed sentence or both, and refuses one that says nothing or holds an extra member', () => {
    const described = [{ typeKind: 'entity', type: 'Widget', description: 'A widget is a unit.' }];
    const fixed = { sentence: 'The mapping has no description for Gizmo, so I cannot say what it means.', names: ['Gizmo'] };
    expect(assistantTurnAnswerSchema.safeParse({ status: 'meaning', described }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'meaning', described: [], noDescription: fixed }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'meaning', described, noDescription: fixed }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'meaning', described: [] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'meaning', described, route: 'view' }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'meaning', described: [{ ...described[0], description: 'x'.repeat(301) }] }).success).toBe(false);
  });

  it('accepts the answer no-description and the member noDescription, and refuses an empty list of names or an extra member', () => {
    const none = { status: 'no-description', route: 'view', sentence: 'The mapping has no description for Gizmo, so I cannot say what it means.', names: ['Gizmo'] };
    expect(assistantTurnAnswerSchema.safeParse(none).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...none, names: [] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...none, cites: [] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, noDescription: 'The mapping has no description for Gizmo, so I cannot say what it means.' }).success).toBe(true);
  });

  it('accepts a citation of a meaning line, alone or beside an element, and refuses one with a member it does not have', () => {
    const description = { key: 'm1', kind: 'description', typeKind: 'entity', type: 'Widget', description: 'A widget is a small unit.' };
    expect(assistantTurnAnswerSchema.safeParse({ ...view, blocks: [{ kind: 'sentences', sentences: [{ text: 'A widget is a small unit.', cites: ['m1'] }] }], citations: [description] }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, citations: [...view.citations, description] }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, citations: [{ ...description, ref }] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, citations: [{ ...description, description: 'x'.repeat(301) }] }).success).toBe(false);
  });

  it('refuses no sentence, more than 12, no citation, a citation of no known form and an unknown member', () => {
    expect(assistantTurnAnswerSchema.safeParse({ ...view, blocks: [{ kind: 'sentences', sentences: [] }] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, blocks: [{ kind: 'sentences', sentences: Array.from({ length: 13 }, () => ({ text: 'x', cites: ['n1'] })) }] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, citations: [] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, citations: [{ key: 'n1', kind: 'entity', ref: { nope: 1 } }] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, extra: 1 }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, calls: 0 }).success).toBe(false);
  });
});

describe('the assistant turn answer: failures', () => {
  it('accepts unavailable of each kind with readStarted, a wait only when given, too-large and too-long', () => {
    for (const kind of ['service', 'timeout', 'rate-limit'] as const) expect(assistantTurnAnswerSchema.safeParse({ status: 'unavailable', kind, readStarted: false }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'unavailable', kind: 'rate-limit', readStarted: true, retryAfterSeconds: 30 }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'unavailable', kind: 'service' }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'too-large', sentence: 'x' }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'too-long', words: 1243, limit: 1000 }).success).toBe(true);
  });
});

describe('the overview of a verdict refusal', () => {
  const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'widget', stableId });
  const overview = (over: Record<string, unknown> = {}) => ({
    sentences: [{ text: 'W-1 is linked to W-2.', cites: ['n1', 'n2'] }],
    citations: [{ key: 'n1', kind: 'entity', ref: ref('W-1') }, { key: 'n2', kind: 'entity', ref: ref('W-2') }],
    coverage: { retrieval: '2 shown · exact', summary: 'The overview cites 2 of the 2 shown elements.' },
    model: 'stub-model',
    ...over,
  });
  const verdict = (over: Record<string, unknown> = {}) => ({ status: 'answered', route: 'refuse', cause: 'verdict', sentence: ASSISTANT_REFUSAL_SENTENCES.verdict, overview: overview(), ...over });
  const parses = (value: unknown) => assistantTurnAnswerSchema.safeParse(value).success;

  it('is carried by a verdict refusal with one sentence and with the most sentences, and keeps every member', () => {
    expect(parses(verdict())).toBe(true);
    const many = Array.from({ length: ASSISTANT_OVERVIEW_SENTENCES_MAX }, (_unused, index) => ({ text: `Sentence ${index}.`, cites: ['n1'] }));
    expect(parses(verdict({ overview: overview({ sentences: many, citations: [{ key: 'n1', kind: 'entity', ref: ref('W-1') }] }) }))).toBe(true);
    expect(parses(verdict({ overview: overview({ sentences: [...many, { text: 'One more.', cites: ['n1'] }], citations: [{ key: 'n1', kind: 'entity', ref: ref('W-1') }] }) }))).toBe(false);
    const parsed = assistantTurnAnswerSchema.parse(verdict());
    expect(parsed).toMatchObject({ overview: { model: 'stub-model', coverage: { retrieval: '2 shown · exact' } } });
  });

  it('is refused on a refusal of any other cause', () => {
    for (const cause of ASSISTANT_REFUSAL_CAUSES.filter((held) => held !== 'verdict')) {
      expect(parses(verdict({ cause, sentence: ASSISTANT_REFUSAL_SENTENCES[cause] })), cause).toBe(false);
    }
  });

  it('is refused when it has no sentence, a sentence citing nothing, a citation no sentence cites, a cited key with no citation, an unknown member, or a sentence that is not the fixed one', () => {
    for (const bad of [
      verdict({ overview: overview({ sentences: [] }) }),
      verdict({ overview: overview({ sentences: [{ text: 'W-1 exists.', cites: [] }], citations: [] }) }),
      verdict({ overview: overview({ sentences: [{ text: 'W-1 exists.', cites: ['n1'] }] }) }),
      verdict({ overview: overview({ sentences: [{ text: 'W-1 is linked to W-2.', cites: ['n1', 'n2', 'n3'] }] }) }),
      verdict({ overview: overview({ extra: 1 }) }),
      verdict({ sentence: 'It is not guilty.' }),
    ]) {
      expect(parses(bad), JSON.stringify(bad).slice(0, 120)).toBe(false);
    }
  });

  it('leaves a refusal without an overview as it was, and the fixed sentence of a refusal is only checked when an overview is present', () => {
    expect(parses({ status: 'answered', route: 'refuse', cause: 'verdict', sentence: ASSISTANT_REFUSAL_SENTENCES.verdict })).toBe(true);
    expect(parses({ status: 'answered', route: 'refuse', cause: 'verdict', sentence: 'x' })).toBe(true);
  });
});

describe('the selection a turn request may carry', () => {
  const parses = (value: unknown) => assistantTurnRequestSchema.safeParse(value).success;

  it('is an optional list of keys on a typed message, at most the keys of a view', () => {
    expect(parses({ ...body, selectionKeys: ['n1'] })).toBe(true);
    expect(parses({ ...body, selectionKeys: [] })).toBe(true);
    expect(parses(body)).toBe(true);
    const keys = (count: number): string[] => Array.from({ length: count }, (_unused, index) => `k${index}`);
    expect(parses({ ...body, selectionKeys: keys(ASSISTANT_VIEW_KEYS_MAX) })).toBe(true);
    expect(parses({ ...body, selectionKeys: keys(ASSISTANT_VIEW_KEYS_MAX + 1) })).toBe(false);
  });

  it('refuses a value that is not a string, an empty string and an unknown member', () => {
    expect(parses({ ...body, selectionKeys: [1] })).toBe(false);
    expect(parses({ ...body, selectionKeys: [''] })).toBe(false);
    expect(parses({ ...body, selectionKeys: 'n1' })).toBe(false);
    expect(parses({ ...body, selection: ['n1'] })).toBe(false);
  });

  it('is refused by the continue and choice forms, which parse without it', () => {
    const token = `${'1'.repeat(10)}.${'a'.repeat(64)}`;
    const base = { sourceId: 'banking', investigationId: 'inv-1', viewElementKeys: ['n1'] };
    const forms = [
      { ...base, continue: { intent: 'shared-devices', entities: { id: 'A-1' }, continueToken: `${'1'.repeat(10)}.${'c'.repeat(64)}.${'a'.repeat(64)}` } },
      { ...base, choice: { intent: 'shared', roles: ['id'], entities: { id: 'A-1' }, choiceToken: token } },
      { ...base, message: 'who else?', confirmation: { pendingId: '0192f000-0000-7000-8000-0000000000a1', plan: `${'1'.repeat(10)}.${'a'.repeat(120)}.${'b'.repeat(64)}`, decision: 'confirm' } },
    ];
    for (const form of forms) {
      expect(parses(form), 'without').toBe(true);
      expect(parses({ ...form, selectionKeys: ['n1'] }), 'with').toBe(false);
    }
  });
});

describe('the assistant turn answer', () => {
  it('accepts a refusal of each cause with its fixed sentence', () => {
    for (const cause of ASSISTANT_REFUSAL_CAUSES) {
      expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'refuse', cause, sentence: ASSISTANT_REFUSAL_SENTENCES[cause] }).success).toBe(true);
    }
  });

  it('accepts the not-answered turn of the view route', () => {
    expect(assistantTurnAnswerSchema.safeParse({ status: 'not-answered', route: 'view', sentence: 'x' }).success).toBe(true);
  });

  it('refuses a member outside the union, an unknown cause and a refusal carrying a result', () => {
    expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'view', sentence: 'x' }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'unavailable', kind: 'oops', readStarted: false }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'too-long', words: 0, limit: 1000 }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'refuse', cause: 'guilty', sentence: 'x' }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'refuse', cause: 'verdict', sentence: 'x', result: {} }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'refuse', cause: 'verdict' }).success).toBe(false);
  });
});

describe('the fixed sentences of a refusal', () => {
  it('are the four agreed sentences, none of which holds a value of the message or a word of the model', () => {
    expect(ASSISTANT_REFUSAL_SENTENCES).toEqual({
      verdict: 'I can’t judge guilt or intent. I can show what the investigation connects.',
      'raw-query': 'I can’t take query text. Describe what you want to see in plain words.',
      'other-source': 'I can only work with the source of this investigation.',
      unplaced: 'I can’t place this message. Rephrase it, or use the manual tools.',
    });
  });
});

const TOKEN = `${'1'.repeat(10)}.${'a'.repeat(64)}`;
const choiceFor = (stableId: string) => ({ intent: 'shared', roles: ['id'], entities: { id: stableId }, choiceToken: TOKEN });

describe('the clarification of an assistant turn', () => {
  const candidate = { title: 'W-884', type: 'Widget', choice: choiceFor('W-884') };
  const clarification = { status: 'clarification', question: 'Which widget do you mean?', candidates: [candidate, { title: 'W-217', type: 'Widget', choice: choiceFor('W-217') }] };

  it('accepts the question with one to the most candidates, each a title and an entity type name', () => {
    expect(assistantTurnAnswerSchema.safeParse(clarification).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...clarification, candidates: [candidate] }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...clarification, candidates: Array.from({ length: ASSISTANT_CLARIFICATION_MAX_CANDIDATES }, () => candidate) }).success).toBe(true);
  });

  it.each([
    ['no candidate', { candidates: [] }],
    ['more candidates than the most', { candidates: Array.from({ length: ASSISTANT_CLARIFICATION_MAX_CANDIDATES + 1 }, () => candidate) }],
    ['a candidate with a key or a reference', { candidates: [{ ...candidate, key: 'c1' }] }],
    ['a candidate with no type', { candidates: [{ title: 'W-884', choice: choiceFor('W-884') }] }],
    ['a candidate with no choice', { candidates: [{ title: 'W-884', type: 'Widget' }] }],
    ['a candidate whose choice has a token of another form', { candidates: [{ ...candidate, choice: { ...choiceFor('W-884'), choiceToken: 'abc' } }] }],
    ['an empty question', { question: '' }],
    ['a member of another form', { route: 'ask' }],
  ])('refuses %s', (_name, over) => {
    expect(assistantTurnAnswerSchema.safeParse({ ...clarification, ...over }).success).toBe(false);
  });

  it('writes the question with the entity type name, in lower case only for a plain capitalised word', () => {
    expect(assistantClarificationQuestion('Widget')).toBe('Which widget do you mean?');
    expect(assistantClarificationQuestion('IP address')).toBe('Which IP address do you mean?');
    expect(assistantClarificationQuestion('widget')).toBe('Which widget do you mean?');
  });
});

describe('the choice of an assistant turn', () => {
  const base = { sourceId: 'banking', investigationId: 'inv-1', viewElementKeys: [] };

  it('is a third form of the request: the intent, the role, the entities and the token, never with a message or a continue', () => {
    expect(assistantTurnRequestSchema.safeParse({ ...base, choice: choiceFor('W-884') }).success).toBe(true);
    expect(assistantTurnRequestSchema.safeParse({ ...base, mask: true, choice: choiceFor('W-884') }).success).toBe(true);
    expect(assistantTurnRequestSchema.safeParse({ ...base, message: 'hi', choice: choiceFor('W-884') }).success).toBe(false);
  });

  it.each([
    ['no token', { intent: 'shared', roles: ['id'], entities: { id: 'W-1' } }],
    ['a token of another form', { ...choiceFor('W-1'), choiceToken: 'abc' }],
    ['no roles', { intent: 'shared', entities: { id: 'W-1' }, choiceToken: TOKEN }],
    ['a member that is not in the form', { ...choiceFor('W-1'), extra: 1 }],
    ['an intent that is not a name', { ...choiceFor('W-1'), intent: '1; DROP' }],
  ])('refuses a choice with %s', (_name, choice) => {
    expect(assistantTurnRequestSchema.safeParse({ ...base, choice }).success).toBe(false);
  });

  it('answers a choice that is not valid with its fixed sentence', () => {
    expect(assistantTurnAnswerSchema.safeParse({ status: 'choice-invalid', sentence: ASSISTANT_CHOICE_INVALID_SENTENCE }).success).toBe(true);
    expect(ASSISTANT_CHOICE_INVALID_SENTENCE).toBe('This choice is no longer valid. Nothing was read.');
  });
});

describe('the limit status of a turn', () => {
  const read = { tool: 'a', kind: 'intent', read: true, rows: 1, quality: 'exact', partial: false };

  it.each(ASSISTANT_LIMITS)('accepts the %s limit with its own fixed sentence and the reads made, and nothing else', (limit) => {
    const answer = { status: 'limit', limit, sentence: ASSISTANT_LIMIT_SENTENCES[limit], reads: [read] };
    expect(assistantTurnAnswerSchema.safeParse(answer).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, reads: [] }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, extra: 1 }).success).toBe(false);
  });

  it('refuses a limit that is not one of the five, and a limit without its sentence or its reads', () => {
    expect(assistantTurnAnswerSchema.safeParse({ status: 'limit', limit: 'tokens', sentence: 'x', reads: [] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'limit', limit: 'calls', reads: [] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'limit', limit: 'calls', sentence: 'x' }).success).toBe(false);
  });

  it('has a different sentence for each limit, none with a digit or a value in it, each pointing at what was read above', () => {
    expect(new Set(Object.values(ASSISTANT_LIMIT_SENTENCES)).size).toBe(ASSISTANT_LIMITS.length);
    for (const sentence of Object.values(ASSISTANT_LIMIT_SENTENCES)) {
      expect(sentence).not.toMatch(/\d/);
      expect(sentence).toMatch(/What was read is shown above\.$/);
    }
    expect(ASSISTANT_LIMIT_SENTENCES.time).toBe('This turn ran out of time, so it stopped. What was read is shown above.');
  });

  it('lets a citation of an answer after tool steps carry the title of the element as the result gave it, and no other member', () => {
    const answer = { status: 'answered', route: 'ask', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is listed.', cites: ['r1'] }] }], coverage: { retrieval: 'x', summary: 'y' }, model: 'm', calls: 4, steps: 2, reads: [read, read]  };
    const cite = { key: 'r1', kind: 'entity', ref: { sourceId: 'banking', entityType: 'widget', stableId: 'A-1' } };
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, citations: [{ ...cite, title: 'Account A-1' }] }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, citations: [{ ...cite, title: '' }] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, citations: [{ ...cite, label: 'x' }] }).success).toBe(false);
  });

  it('names the limit that ended the reading of an answered turn, in the answer after tool steps and in Ask’s single read, and no other value', () => {
    const answer = { status: 'answered', route: 'ask', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is listed.', cites: ['s1'] }] }], citations: [], coverage: { retrieval: 'x', summary: 'y' }, model: 'm', calls: 4, steps: 2, reads: [read, read]  };
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, stoppedAt: 'rows' }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, stoppedAt: 'tokens' }).success).toBe(false);
  });
});

describe('the answer of the ask route after tool steps', () => {
  const ref = { sourceId: 'banking', entityType: 'widget', stableId: 'A-1' };
  const answer = { status: 'answered', route: 'ask', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is listed.', cites: ['n1'] }] }], citations: [{ key: 'n1', kind: 'entity', ref }], coverage: { retrieval: '2 shown', summary: 'The answer cites 1 of the 2 elements the reads returned.' }, model: 'm', calls: 4, steps: 2, reads: [{ tool: 'a', kind: 'intent', read: true, rows: 1, quality: 'exact', partial: false }, { tool: 'b', kind: 'template', read: false }]  };

  it('takes a citation without titleCut as before, takes one with it, and refuses a titleCut that is not a positive whole limit or holds another key', () => {
    const withCut = (titleCut: unknown) => ({ ...answer, citations: [{ key: 'n1', kind: 'entity', ref, title: 'Ana Si…', titleCut }] });
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, citations: [{ key: 'n1', kind: 'entity', ref, title: 'Ana Si' }] }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse(withCut({ limitBytes: 1024 })).success).toBe(true);
    for (const bad of [{}, { limitBytes: 0 }, { limitBytes: -5 }, { limitBytes: 1.5 }, { limitBytes: '1024' }, { limitBytes: 1024, extra: true }]) {
      expect(assistantTurnAnswerSchema.safeParse(withCut(bad)).success).toBe(false);
    }
  });

  it('accepts the sentences with their citations, the coverage, the model, the calls and at least two steps', () => {
    expect(assistantTurnAnswerSchema.safeParse(answer).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, reads: [] }).success).toBe(false);
  });

  it('accepts no citation of an element (a sentence may cite the line of a read only), and refuses no step, no sentence, an extra member, and the answer of Ask together with the sentences', () => {
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, steps: 1 }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, steps: 0 }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, sentences: [] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, citations: [] }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, extra: 1 }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, answer: { refused: { cause: 'no-intent', sentence: 'x' } } }).success).toBe(false);
  });
});

describe('the summary an assistant turn carries', () => {
  const base = { sourceId: 'a', investigationId: 'i', viewElementKeys: [] };
  const TOKEN = 'v1.cur00001.aaaa.bbbb.cccc';

  it('is carried by the message form only: the choice and continue forms refuse it', () => {
    expect(assistantTurnRequestSchema.safeParse({ ...base, message: 'x', summaryToken: TOKEN }).success).toBe(true);
    expect(assistantTurnRequestSchema.safeParse({ ...base, message: 'x', summaryToken: '' }).success).toBe(false);
    expect(assistantTurnRequestSchema.safeParse({ ...base, continue: { intent: 'i', entities: {}, continueToken: `${'1'.repeat(10)}.${'c'.repeat(64)}.${'a'.repeat(64)}` }, summaryToken: TOKEN }).success).toBe(false);
    expect(assistantTurnRequestSchema.safeParse({ ...base, choice: { intent: 'i', roles: ['id'], entities: { id: 'x' }, choiceToken: `${'1'.repeat(10)}.${'a'.repeat(64)}` }, summaryToken: TOKEN }).success).toBe(false);
  });

  it('answers a summary that cannot be used with its fixed sentence and nothing else', () => {
    expect(ASSISTANT_SUMMARY_INVALID_SENTENCE).toBe('This summary can no longer be used. Generate it again.');
    expect(assistantTurnAnswerSchema.safeParse({ status: 'summary-invalid', sentence: ASSISTANT_SUMMARY_INVALID_SENTENCE }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'summary-invalid', sentence: ASSISTANT_SUMMARY_INVALID_SENTENCE, cause: 'expired' }).success).toBe(false);
  });
});

describe('the view answer that rests on a summary', () => {
  const view = { status: 'answered', route: 'view', blocks: [{ kind: 'sentences', sentences: [{ text: 'x', cites: ['n1'] }] }], citations: [{ key: 'n1', kind: 'entity', ref: { sourceId: 'a', entityType: 'k', stableId: 's' } }], coverage: { retrieval: '1 shown', summary: 'The draft cites 1 of the 1 shown elements.' }, model: 'm', calls: 2  };

  it('carries the positions of the summary sentences it cites and the line that says so, each only when there are some', () => {
    expect(assistantTurnAnswerSchema.safeParse(view).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, summarySentencesCited: [1, 3], coverage: { ...view.coverage, summaryCited: "Cites the summary's sentences 1 and 3." } }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, summarySentencesCited: [] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, summarySentencesCited: [0] }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...view, summarySentencesCited: [13] }).success).toBe(false);
  });
});

describe('the confirmation of a heavy step', () => {
  const plan = `${'1'.repeat(10)}.${'a'.repeat(200)}.${'b'.repeat(64)}`;
  const pendingId = '0192f000-0000-7000-8000-0000000000a1';
  const base = { sourceId: 'banking', investigationId: 'inv-1', viewElementKeys: ['n1'] };
  const waiting = { status: 'confirmation', pendingId, plan, step: { tool: 'shared', kind: 'intent', subject: 'A-9', count: { quality: 'lowerBound', value: 1000 }, page: 25 }, reads: [{ tool: 'a', kind: 'intent', read: true, rows: 1, quality: 'exact', partial: false }] };

  it('accepts the waiting answer with the pending id, the plan, what the step would read and the reads so far, and nothing else', () => {
    expect(assistantTurnAnswerSchema.safeParse(waiting).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ ...waiting, extra: 1 }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...waiting, continueToken: `${'1'.repeat(10)}.${'a'.repeat(64)}` }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...waiting, step: { ...waiting.step, page: 0 } }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...waiting, plan: 'not a plan' }).success).toBe(false);
    expect(assistantTurnAnswerSchema.safeParse({ ...waiting, plan: `${'1'.repeat(10)}.${'a'.repeat(ASSISTANT_PLAN_MAX_CHARACTERS)}.${'b'.repeat(64)}` }).success).toBe(false);
  });

  it('takes the decision as a form of its own, with the message and the view, and as no other form', () => {
    const form = { ...base, message: 'who else?', confirmation: { pendingId, plan, decision: 'confirm' } };
    expect(assistantTurnRequestSchema.safeParse(form).success).toBe(true);
    for (const decision of ['skip', 'cancel']) expect(assistantTurnRequestSchema.safeParse({ ...form, confirmation: { ...form.confirmation, decision } }).success).toBe(true);
    for (const bad of [{ ...form, confirmation: { ...form.confirmation, decision: 'run' } }, { ...form, confirmation: { ...form.confirmation, pendingId: 'x' } }, { ...form, confirmation: { ...form.confirmation, extra: 1 } }, { ...form, continue: { intent: 'a', entities: {}, continueToken: `${'1'.repeat(10)}.${'a'.repeat(64)}` } }, { ...base, confirmation: form.confirmation }]) {
      expect(assistantTurnRequestSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('answers a decision that is no longer valid with its fixed sentence, and a cancel with nothing more', () => {
    expect(assistantTurnAnswerSchema.safeParse({ status: 'confirmation-invalid', sentence: ASSISTANT_CONFIRMATION_INVALID_SENTENCE }).success).toBe(true);
    expect(ASSISTANT_CONFIRMATION_INVALID_SENTENCE).toBe('This confirmation is no longer valid. Nothing was read.');
    expect(assistantTurnAnswerSchema.safeParse({ status: 'cancelled' }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'cancelled', extra: 1 }).success).toBe(false);
  });
});

describe('the events of a streamed turn', () => {
  it('accepts a step of each phase, with a tool, a label and a subject only for a read', async () => {
    const { assistantStepMembersSchema, assistantTurnStreamEventSchema } = await import('./assistant-turn.js');
    for (const phase of ['routing', 'reading-view', 'answering'] as const) expect(assistantStepMembersSchema.safeParse({ n: 1, phase }).success).toBe(true);
    expect(assistantStepMembersSchema.safeParse({ n: 2, phase: 'reading', tool: 'shared', label: 'Shared', subject: 'A-1' }).success).toBe(true);
    for (const bad of [{ n: 1, phase: 'routing', tool: 'x' }, { n: 0, phase: 'routing' }, { n: 1, phase: 'thinking' }, { n: 1, phase: 'reading', tool: 'x', text: 'hello' }, { n: 1, phase: 'reading', label: 'x'.repeat(81) }, { n: 1, phase: 'reading', subject: 'x'.repeat(401) }]) {
      expect(assistantStepMembersSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(assistantStepMembersSchema.safeParse({ n: 2, phase: 'reading', tool: 'shared', kind: 'intent' }).success).toBe(true);
    const read = { tool: 'shared', kind: 'intent', subject: 'A-1', read: true, rows: 2, quality: 'exact', partial: false };
    expect(assistantStepMembersSchema.safeParse({ n: 3, phase: 'read-done', read }).success).toBe(true);
    expect(assistantStepMembersSchema.safeParse({ n: 3, phase: 'read-done', read: { tool: 'x', kind: 'view', read: false } }).success).toBe(true);
    // a finished read always carries its record, and nothing else carries one; a count that is not known has no number, as in the answer
    for (const bad of [{ n: 3, phase: 'read-done' }, { n: 3, phase: 'reading', tool: 'x', read }, { n: 3, phase: 'answering', read }, { n: 3, phase: 'read-done', tool: 'x', read }, { n: 3, phase: 'read-done', read: { ...read, quality: 'unknown' } }, { n: 2, phase: 'routing', kind: 'intent' }]) {
      expect(assistantStepMembersSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(assistantTurnStreamEventSchema.safeParse({ event: 'step', n: 1, phase: 'routing' }).success).toBe(true);
    expect(assistantTurnStreamEventSchema.safeParse({ event: 'step', n: 1, phase: 'routing', extra: 1 }).success).toBe(false);
  });

  it('accepts the answer line only as exactly one turn answer, and an error line with its code and trace ID', async () => {
    const { assistantTurnStreamEventSchema } = await import('./assistant-turn.js');
    const refusal = { status: 'answered', route: 'refuse', cause: 'verdict', sentence: 'x' };
    expect(assistantTurnStreamEventSchema.safeParse({ event: 'answer', answer: refusal }).success).toBe(true);
    expect(assistantTurnStreamEventSchema.safeParse({ event: 'answer', answer: { status: 'nope' } }).success).toBe(false);
    expect(assistantTurnStreamEventSchema.safeParse({ event: 'answer', answer: refusal, extra: 1 }).success).toBe(false);
    expect(assistantTurnStreamEventSchema.safeParse({ event: 'error', code: 'INTERNAL_ERROR', message: 'm', traceId: 't' }).success).toBe(true);
    expect(assistantTurnStreamEventSchema.safeParse({ event: 'error', code: 'INTERNAL_ERROR' }).success).toBe(false);
  });
});

describe('the table answers', () => {
  const cite = { key: 'n1', kind: 'entity', ref: { sourceId: 'a', entityType: 'widget', stableId: 'W-1' } };
  const table = { title: 'widgets · 1 row', note: 'Each row selects its elements on the graph.', columns: ['Element', 'Type'], rows: [{ cells: ['Account A-1', 'widget'], cites: ['n1'] }] };
  const view = { status: 'answered', route: 'view', blocks: [{ kind: 'table', table }], citations: [cite], coverage: { retrieval: 'r', summary: '1 of 1 widgets in view shown · exact' }, model: 'm', calls: 2 };
  const loop = { ...view, steps: 2, reads: [{ tool: 'view', kind: 'view', read: true, rows: 1, quality: 'exact', partial: false }] };
  const parses = (answer: unknown): boolean => assistantTurnAnswerSchema.safeParse(answer).success;

  it('takes the table of the view call and the table after tool steps, with the counts of rows dropped and not shown', () => {
    expect(parses(view)).toBe(true);
    expect(parses({ ...view, blocks: [{ kind: 'table', table: { ...table, droppedRows: 2, moreNotShown: 5 } }] })).toBe(true);
    expect(parses({ ...view, noDescription: 'The mapping has no description for Widget, so I cannot say what it means.' })).toBe(true);
    expect(parses(loop)).toBe(true);
    expect(parses({ ...loop, stoppedAt: 'steps' })).toBe(true);
  });

  it('refuses a row over a bound, a cell count that differs from the columns, a label or cell over its length, a row with no cite and a count that is not positive', () => {
    const cases: [string, unknown][] = [
      ['seven columns', { ...table, columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], rows: [{ cells: ['1', '2', '3', '4', '5', '6', '7'], cites: ['n1'] }] }],
      ['a label over 40', { ...table, columns: ['L'.repeat(41), 'Type'] }],
      ['a cell over 80', { ...table, rows: [{ cells: ['C'.repeat(81), 'widget'], cites: ['n1'] }] }],
      ['a short row', { ...table, rows: [{ cells: ['Account A-1'], cites: ['n1'] }] }],
      ['no cite', { ...table, rows: [{ cells: ['Account A-1', 'widget'], cites: [] }] }],
      ['seven cites', { ...table, rows: [{ cells: ['Account A-1', 'widget'], cites: ['n1', 'n1', 'n1', 'n1', 'n1', 'n1', 'n1'] }] }],
      ['no row', { ...table, rows: [] }],
      ['26 rows', { ...table, rows: Array.from({ length: 26 }, () => ({ cells: ['Account A-1', 'widget'], cites: ['n1'] })) }],
      ['zero dropped', { ...table, droppedRows: 0 }],
      ['an extra member', { ...table, extra: 1 }],
      ['no note', { ...table, note: undefined }],
      ['a note of 701 characters', { ...table, note: 'n'.repeat(701) }],
    ];
    for (const [name, bad] of cases) expect(parses({ ...view, blocks: [{ kind: 'table', table: bad }] }), name).toBe(false);
    expect(parses({ ...view, table })).toBe(false);
    expect(parses({ ...view, sentences: [{ text: 'x', cites: ['n1'] }] })).toBe(false);
    expect(parses({ ...view, route: 'ask' })).toBe(false);
  });
});


describe('the blocks of an answer', () => {
  const cite = { key: 'n1', kind: 'entity', ref: { sourceId: 'a', entityType: 'widget', stableId: 'W-1' } };
  const sentencesBlock = (count = 1) => ({ kind: 'sentences', sentences: Array.from({ length: count }, () => ({ text: 'Account A-1 is in view.', cites: ['n1'] })) });
  const tableBlock = (rows = 1) => ({ kind: 'table', table: { title: 'widgets · 1 row', note: 'Each row selects its elements on the graph.', columns: ['Element'], rows: Array.from({ length: rows }, () => ({ cells: ['Account A-1'], cites: ['n1'] })) } });
  const answerOf = (blocks: unknown) => ({ status: 'answered', route: 'view', blocks, citations: [cite], coverage: { retrieval: 'r', summary: 's' }, model: 'm', calls: 2 });
  const parses = (blocks: unknown): boolean => assistantTurnAnswerSchema.safeParse(answerOf(blocks)).success;

  it('keeps the blocks in the order they are given, a sentences block then a table block and the other way round', () => {
    const parsed = assistantTurnAnswerSchema.parse(answerOf([sentencesBlock(), tableBlock(), sentencesBlock()]));
    expect(parsed.status === 'answered' && 'blocks' in parsed ? parsed.blocks.map((block) => block.kind) : []).toEqual(['sentences', 'table', 'sentences']);
    expect(parses([tableBlock(), sentencesBlock()])).toBe(true);
  });

  it('refuses no block, five blocks, a block of an unknown kind and a block with a member its kind does not have', () => {
    expect(parses([])).toBe(false);
    expect(parses([sentencesBlock(), tableBlock(), sentencesBlock(), tableBlock(), sentencesBlock()])).toBe(false);
    expect(parses([sentencesBlock(), tableBlock(), sentencesBlock(), tableBlock()])).toBe(true);
    expect(parses([{ kind: 'list', items: [] }])).toBe(false);
    expect(parses([{ ...sentencesBlock(), extra: 1 }])).toBe(false);
    expect(parses([{ kind: 'sentences', table: {} }])).toBe(false);
  });

  it('holds at most 12 sentences in all the sentences blocks and 25 table rows in all the table blocks', () => {
    expect(parses([sentencesBlock(6), sentencesBlock(6)])).toBe(true);
    expect(parses([sentencesBlock(7), sentencesBlock(6)])).toBe(false);
    expect(parses([tableBlock(13), tableBlock(12)])).toBe(true);
    expect(parses([tableBlock(13), tableBlock(13)])).toBe(false);
  });

  it('reads the sentences and the tables of the blocks, in order', () => {
    const parsed = assistantTurnAnswerSchema.parse(answerOf([sentencesBlock(2), tableBlock(3), sentencesBlock(1)]));
    if (parsed.status !== 'answered' || !('blocks' in parsed)) throw new Error('not a blocks answer');
    expect(sentencesOfBlocks(parsed.blocks)).toHaveLength(3);
    expect(tablesOfBlocks(parsed.blocks).map((table) => table.rows.length)).toEqual([3]);
  });
});

describe('the ask route answering a value that does not fit', () => {
  const refused = { cause: 'value-not-fit', sentence: 'There is no widget with that id. Nothing was run.', intent: 'shared', valueNotFit: { kind: 'not-found', needed: 'widget' } };
  const read = { tool: 'a', kind: 'intent', read: true, rows: 1, quality: 'exact', partial: false };

  it('carries the refusal, with the reads of the earlier steps when a tool loop ended with it, and no limit', () => {
    expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'ask', answer: { refused } }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'ask', answer: { refused }, reads: [read] }).success).toBe(true);
    expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'ask', answer: { refused: { ...refused, valueNotFit: undefined } } }).success).toBe(false);
  });
});

describe('the list block of an answer', () => {
  const view = { status: 'answered', route: 'view', citations: [{ key: 'n1', kind: 'entity', ref: { sourceId: 'a', entityType: 't', stableId: 'e1' } }], coverage: { retrieval: '1 shown · exact', summary: 'The answer cites 1 of the 1 shown elements.' }, model: 'm', calls: 1 };
  const item = (text = 'Owner: J. L.') => ({ text, cites: ['n1'] });
  const withBlocks = (blocks: unknown[]) => assistantTurnAnswerSchema.safeParse({ ...view, blocks });

  it('accepts a list of 1 to 12 items with an optional label of 1 to 40 characters', () => {
    expect(withBlocks([{ kind: 'list', label: 'Where it came from', items: [item()] }]).success).toBe(true);
    expect(withBlocks([{ kind: 'list', items: Array.from({ length: ASSISTANT_LIST_ITEMS_MAX }, () => item()) }]).success).toBe(true);
    expect(withBlocks([{ kind: 'list', label: 'x'.repeat(ASSISTANT_LIST_LABEL_MAX), items: [item()] }]).success).toBe(true);
  });

  it('refuses no item, a thirteenth item, an empty text, a label over 40 characters, an empty label, and any other member', () => {
    expect(withBlocks([{ kind: 'list', items: [] }]).success).toBe(false);
    expect(withBlocks([{ kind: 'list', items: Array.from({ length: ASSISTANT_LIST_ITEMS_MAX + 1 }, () => item()) }]).success).toBe(false);
    expect(withBlocks([{ kind: 'list', items: [item('')] }]).success).toBe(false);
    expect(withBlocks([{ kind: 'list', label: 'x'.repeat(ASSISTANT_LIST_LABEL_MAX + 1), items: [item()] }]).success).toBe(false);
    expect(withBlocks([{ kind: 'list', label: '', items: [item()] }]).success).toBe(false);
    expect(withBlocks([{ kind: 'list', items: [item()], extra: 1 }]).success).toBe(false);
    expect(withBlocks([{ kind: 'list', items: [{ ...item(), extra: 1 }] }]).success).toBe(false);
    expect(withBlocks([{ kind: 'list', label: 'Where', items: undefined }]).success).toBe(false);
  });

  it('counts the items of lists with the sentences toward 12 in all, and leaves the table and block totals as they were', () => {
    const sentences = (count: number) => ({ kind: 'sentences', sentences: Array.from({ length: count }, () => item()) });
    expect(withBlocks([sentences(6), { kind: 'list', items: Array.from({ length: 6 }, () => item()) }]).success).toBe(true);
    expect(withBlocks([sentences(7), { kind: 'list', items: Array.from({ length: 6 }, () => item()) }]).success).toBe(false);
    expect(withBlocks([sentences(1), { kind: 'list', items: [item()] }, sentences(1), { kind: 'list', items: [item()] }, sentences(1)]).success).toBe(false);
  });

  it('refuses a list inside a list item, inside a table, and inside the overview of a refusal', () => {
    expect(withBlocks([{ kind: 'list', items: [{ ...item(), items: [item()] }] }]).success).toBe(false);
    expect(withBlocks([{ kind: 'list', items: [{ text: 'x', cites: ['n1'], kind: 'list' }] }]).success).toBe(false);
    expect(withBlocks([{ kind: 'table', table: { title: 't', columns: ['A'], rows: [{ cells: ['x'], cites: ['n1'] }], note: 'n', list: { kind: 'list', items: [item()] } } }]).success).toBe(false);
    const overview = { blocks: [{ kind: 'list', items: [item()] }], citations: view.citations, coverage: view.coverage, model: 'm' };
    expect(assistantTurnAnswerSchema.safeParse({ status: 'answered', route: 'refuse', cause: 'verdict', sentence: ASSISTANT_REFUSAL_SENTENCES.verdict, overview }).success).toBe(false);
  });

  it('gives the lists of an answer in order and leaves the sentences of the sentences blocks alone', () => {
    const parsed = withBlocks([{ kind: 'sentences', sentences: [item('A.')] }, { kind: 'list', label: 'L', items: [item('B.')] }, { kind: 'list', items: [item('C.')] }]);
    if (!parsed.success || !('blocks' in parsed.data)) throw new Error('not blocks');
    expect(listsOfBlocks(parsed.data.blocks).map((list) => list.items[0]?.text)).toEqual(['B.', 'C.']);
    expect(sentencesOfBlocks(parsed.data.blocks).map((sentence) => sentence.text)).toEqual(['A.']);
  });
});

describe('the words of a table that a stored answer writes again', () => {
  it('writes the title, the clause of a unit and the note by one rule', async () => {
    const { pluralOf, tableNote, tableTitle, tableUnitClause, ASSISTANT_TABLE_SELECT_SENTENCE } = await import('./assistant-turn.js');
    expect(tableTitle('Widgets', 25)).toBe('Widgets · 25 rows');
    expect(tableTitle('Widgets', 1, 'Ana Silva')).toBe('Widgets of Ana Silva · 1 row');
    expect(tableUnitClause('size', 'sizeUsd', 'USD')).toBe('Size in USD.');
    expect(tableUnitClause(undefined, 'weight', 'kg')).toBe('Weight in kg.');
    expect(tableNote([])).toBe(ASSISTANT_TABLE_SELECT_SENTENCE);
    expect(tableNote(['Size in USD.'])).toBe(`Size in USD. ${ASSISTANT_TABLE_SELECT_SENTENCE}`);
    expect(['Widget', 'Company', 'Box', 'Match', 'Day'].map(pluralOf)).toEqual(['Widgets', 'Companies', 'Boxes', 'Matches', 'Days']);
  });

  it('takes the type of the rows, the anchor and the properties of the units on the live table, and refuses another member', async () => {
    const { assistantTableSchema } = await import('./assistant-turn.js');
    const base = { title: 'T', columns: ['A'], rows: [{ cells: ['x'], cites: ['n1'] }], note: 'n' };
    expect(assistantTableSchema.safeParse({ ...base, subject: 'widget', anchor: 'Ana', units: [{ type: 'widget', property: 'sizeUsd' }] }).success).toBe(true);
    expect(assistantTableSchema.safeParse({ ...base, units: [{ type: 'widget', property: 'sizeUsd', unit: 'USD' }] }).success).toBe(false);
    expect(assistantTableSchema.safeParse({ ...base, subject: '' }).success).toBe(false);
  });
});


describe('the line the server writes for each screening that ran in a turn', () => {
  const read = { tool: 'a', kind: 'intent', read: true, rows: 1, quality: 'exact', partial: false };
  const answer = { status: 'answered', route: 'view', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is listed.', cites: ['s1'] }] }], citations: [], coverage: { retrieval: 'x', summary: 'y' }, model: 'm', calls: 4, steps: 2, reads: [read, read] };
  const note = { screeningId: '0192f000-0000-7000-8000-0000000000d1', line: SCREENING_LINE };
  const second = { ...note, screeningId: '0192f000-0000-7000-8000-0000000000d2' };
  const accepts = (value: unknown): boolean => assistantTurnAnswerSchema.safeParse(value).success;

  it('is carried, with every ID in order, by an answer after tool steps and by a table after tool steps, and an answer without it parses as before', () => {
    expect(accepts({ ...answer, screenings: [note, second] })).toBe(true);
    expect(accepts({ ...answer, route: 'ask', screenings: [note] })).toBe(true);
    expect(accepts(answer)).toBe(true);
    expect(SCREENING_LINE).toBe('Screening ran against the operator\'s lists. The results are in Screening.');
  });

  it('may name a variant of the line from a closed set, and refuses any other code or a line of another text', () => {
    expect(accepts({ ...answer, screenings: [{ ...note, variant: 'nothing-compared' }] })).toBe(true);
    expect(accepts({ ...answer, screenings: [{ ...note, variant: 'something-else' }] })).toBe(false);
    expect(accepts({ ...answer, screenings: [{ ...note, line: 'Nothing matched.' }] })).toBe(false);
  });

  it('is carried too by a turn that reached a limit, by Ask\'s own answer after tool steps and by a confirmation that waits', () => {
    expect(accepts({ status: 'limit', limit: 'time', sentence: 'x', reads: [read], screenings: [note, second] })).toBe(true);
    expect(accepts({ status: 'answered', route: 'ask', answer: { refused: { cause: 'no-intent', sentence: 'x' } }, screenings: [note] })).toBe(true);
    expect(accepts({ status: 'confirmation', pendingId: '0192f000-0000-7000-8000-0000000000d3', plan: `1.abc.${'0'.repeat(64)}`, step: { tool: 't', kind: 'intent', count: { quality: 'exact', value: 1 }, page: 1 }, reads: [], screenings: [note] })).toBe(true);
  });

  it('refuses an empty list, a list of more than 32, an ID that is not an ID, a line that is not the fixed one, and any member beside them', () => {
    const bads = [[], Array.from({ length: 33 }, () => note), [{ ...note, screeningId: 'x' }], [{ ...note, screeningId: '' }], [{ ...note, line: 'Two names matched.' }], [{ ...note, line: `${SCREENING_LINE} 3 matched.` }], [{ screeningId: note.screeningId }], [{ line: SCREENING_LINE }], [{ ...note, matches: 3 }], [{ ...note, names: ['A'] }], [{ ...note, listId: 'list-one' }], note];
    for (const bad of bads) expect(accepts({ ...answer, screenings: bad }), JSON.stringify(bad)).toBe(false);
  });

  it('is carried by a refusal and a sentence that nothing could be answered, which a turn that screened can end with', () => {
    expect(accepts({ status: 'answered', route: 'refuse', cause: 'unplaced', sentence: ASSISTANT_REFUSAL_SENTENCES.unplaced, screenings: [note] })).toBe(true);
    expect(accepts({ status: 'not-answered', route: 'view', sentence: 'x', screenings: [note] })).toBe(true);
    expect(accepts({ status: 'no-description', route: 'view', sentence: 'x', names: ['a'], screenings: [note, second] })).toBe(true);
  });

  it('is refused where it does not belong: on a failure and a cancel', () => {
    expect(accepts({ status: 'cancelled', screenings: [note] })).toBe(false);
    expect(accepts({ status: 'unavailable', kind: 'timeout', readStarted: true, screenings: [note] })).toBe(false);
  });
});

describe('the read of a built-in tool', () => {
  const starter = { tool: 'get_elements', kind: 'starter', read: true, rows: 3, quality: 'exact', partial: false };
  it('is a read of its own kind, with a number for every count that is known and none for an unknown one', async () => {
    const { assistantReadSchema } = await import('./assistant-turn.js');
    expect(assistantReadSchema.safeParse(starter).success).toBe(true);
    expect(assistantReadSchema.safeParse({ ...starter, quality: 'lowerBound', partial: true }).success).toBe(true);
    expect(assistantReadSchema.safeParse({ ...starter, quality: 'unknown' }).success).toBe(false);
    const { rows: _rows, ...noRows } = starter;
    expect(assistantReadSchema.safeParse({ ...noRows, quality: 'unknown' }).success).toBe(true);
    expect(assistantReadSchema.safeParse({ ...noRows, quality: 'exact' }).success).toBe(false);
    expect(assistantReadSchema.safeParse({ ...starter, kind: 'builtin' }).success).toBe(false);
  });
});

describe('the title cut of a citation in the view answer after tool steps', () => {
  const ref = { sourceId: 'demo', entityType: 'widget', stableId: 'A-1' };
  const read = { tool: 'a', kind: 'intent', read: true, rows: 1, quality: 'exact', partial: false };
  const answer = { status: 'answered', route: 'view', blocks: [{ kind: 'sentences', sentences: [{ text: 'Account A-1 is listed.', cites: ['n1'] }] }], coverage: { retrieval: 'x', summary: 'y' }, model: 'm', calls: 4, steps: 2, reads: [read, read] };
  const accepts = (titleCut: unknown): boolean => assistantTurnAnswerSchema.safeParse({ ...answer, citations: [{ key: 'n1', kind: 'entity', ref, title: 'Ana Si…', titleCut }] }).success;

  it('takes a titleCut with a positive whole limit and refuses any other', () => {
    expect(assistantTurnAnswerSchema.safeParse({ ...answer, citations: [{ key: 'n1', kind: 'entity', ref, title: 'Ana Si' }] }).success).toBe(true);
    expect(accepts({ limitBytes: 16384 })).toBe(true);
    for (const bad of [{}, { limitBytes: 0 }, { limitBytes: -5 }, { limitBytes: 1.5 }, { limitBytes: 1024, extra: true }]) expect(accepts(bad)).toBe(false);
  });
});
