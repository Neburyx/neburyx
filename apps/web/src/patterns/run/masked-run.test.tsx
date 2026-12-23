import { act, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FULL_MASK, savedPatternSchema, type BuiltInDefinition, type PatternPreviewResponse, type PatternRunResponse } from '@neburyx/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '../../api/client.js';
import { setMaskKeepingView } from '../../state/test-data.js';
import { PREVIEW, definitionOk, failure, listOf, listed, openPatterns, patternsWorkspace, settle, type KitOptions } from '../patterns-kit.js';
import { loadGraph } from '../../workspace/context-menu-kit.js';
import { typedNode } from '../../workspace/filters-kit.js';
import { afterDebounce, builderProfile, conditionsProfile, inRun, openBuilder, previewed, ran, runButton, runWorkspace, toggleType, within } from './run-kit.js';

vi.setConfig({ testTimeout: 20_000 });
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.useRealTimers();
});

const ID = '0192f000-0000-7000-8000-000000000001';
const LOCKED = 'B-secret is masked for your role. Remove this condition, or ask an administrator to change your access.';
const SWITCHED = 'B-secret is masked while masking is on. Remove this condition, or turn masking off.';
const REFUSED: ApiResult<PatternPreviewResponse> = { ok: true, value: { status: 'invalid', problems: [{ path: ['steps', 0, 'conditions', 0, 'property'], code: 'personal-data-masked', property: 'n-b.b-secret' }] } };
const READY: ApiResult<PatternPreviewResponse> = { ok: true, value: { status: 'ok', preview: PREVIEW } };
const RUN_REFUSED = { ok: false as const, failure: failure('INVALID_REQUEST', { reason: 'pattern-masked-condition', property: 'n-b.b-secret' }) };

const alerts = (): string[] => inRun().queryAllByRole('alert').map((alert) => alert.textContent ?? '');
const tryAgain = (): HTMLElement | null => inRun().queryByRole('button', { name: 'Try again' });
const saveOff = (name: string): boolean => inRun().getByRole('button', { name }).hasAttribute('disabled');
const press = async (name: string): Promise<void> => {
  await userEvent.click(screen.getByRole('button', { name }));
  await settle();
};

async function saved(asks: boolean, options: KitOptions, lock: 'policy' | 'switch' = 'policy') {
  const item = listed({ id: ID, name: 'Alpha', ...(asks ? { askForStartingEntity: true, anchor: null } : {}) });
  const kit = await patternsWorkspace({ ...options, patterns: { listPatterns: async () => ({ ok: true, value: { items: [item], nextCursor: null } }), ...options.patterns } });
  act(() => (lock === 'policy' ? kit.state.lockMask('a') : kit.state.setMask(true)));
  await settle();
  await openPatterns();
  // a change of the mask drops what was read: the entity the investigation was opened on is loaded again, to be started from
  act(() => loadGraph(kit.state, [typedNode('acc-1', 'kind-a')], []));
  await settle();
  await press('Run Alpha');
  return kit;
}

describe('the preview of a pattern with a condition on a masked property', () => {
  it.each([
    ['policy', LOCKED],
    ['switch', SWITCHED],
  ] as const)('says why in place of the words, under a mask held by %s: Run is off, nothing is tried again and nothing blames the mapping', async (lock, sentence) => {
    await saved(true, { preview: async () => REFUSED }, lock);
    expect(alerts()).toEqual([sentence]);
    expect(runButton().disabled).toBe(true);
    expect(document.getElementById(runButton().getAttribute('aria-describedby') ?? '')?.textContent).toBe(sentence);
    expect(tryAgain()).toBeNull();
    expect(inRun().queryByText(/could not be made|mapping/i)).toBeNull();
  });

  it('keeps the words and Try again where a problem is not the mask', async () => {
    await saved(true, { preview: async () => ({ ok: true, value: { status: 'invalid', problems: [{ path: ['steps', 0], code: 'not-filterable' }] } }) });
    expect(alerts()[0]).toContain('The preview could not be made.');
    expect(tryAgain()).toBeTruthy();
  });

  it('turns Run and Save off for a draft refused after its check passed, offers editing, and asks again once it is changed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let refused = true;
    await runWorkspace({ preview: async () => (refused ? REFUSED : READY) });
    await previewed();
    expect(runButton().disabled).toBe(true);
    expect(saveOff('Save pattern…')).toBe(true);
    refused = false;
    await press('Edit');
    await toggleType(1, 'r-2');
    await afterDebounce();
    await userEvent.click(screen.getByRole('button', { name: /^Preview/ }));
    await settle();
    expect(alerts()).toEqual([]);
    expect(saveOff('Save pattern…')).toBe(false);
  });
});

describe('a run refused for a masked condition', () => {
  it('says which property and why, without Try again, and turns Run off, when the words were still shown', async () => {
    await saved(true, { preview: async () => READY, patterns: { runSavedPattern: async () => RUN_REFUSED } });
    expect(runButton().disabled).toBe(false);
    await userEvent.click(runButton());
    await settle();
    expect(alerts().join(' ')).toContain(LOCKED);
    expect(tryAgain()).toBeNull();
    expect(inRun().queryByRole('button', { name: 'Run pattern' }) === null || runButton().disabled).toBe(true);
    expect(inRun().queryByText(/did not accept/)).toBeNull();
  });

  it('says it for a pattern that holds its start and runs at once', async () => {
    await saved(false, { preview: async () => READY, patterns: { runSavedPattern: async () => RUN_REFUSED } });
    expect(alerts().join(' ')).toContain(LOCKED);
    expect(tryAgain()).toBeNull();
  });

  it('says it once where the preview is refused too', async () => {
    await saved(false, { preview: async () => REFUSED, patterns: { runSavedPattern: async () => RUN_REFUSED } });
    expect(alerts()).toEqual([LOCKED]);
    expect(runButton().disabled).toBe(true);
  });

  it('leaves another failure of a run its own words and Try again', async () => {
    await saved(false, { preview: async () => READY, patterns: { runSavedPattern: async () => ({ ok: false, failure: failure('SOURCE_BUSY') }) } });
    expect(tryAgain()).toBeTruthy();
    expect(runButton().disabled).toBe(false);
  });

});

describe('the steps in words of a built-in definition on a masked property', () => {
  const FAN: BuiltInDefinition = { id: 'fan-out', name: 'Fan-out', description: 'One account sends to many accounts.', group: 'AML typologies', tag: 'AML', definition: { anchorType: 'kind-a', steps: [{ relationshipTypes: ['r-1'], direction: 'out', arrivesAt: 'n-b', conditions: [{ on: 'neighbor', property: 'b-secret', op: 'eq', value: { kind: 'text', value: 'x' } }] }] } };

  it('says the property is masked, with nothing to try again, and turns the row’s Run off, by button and by menu', async () => {
    const kit = await patternsWorkspace({ list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN] } }), preview: async () => REFUSED });
    act(() => kit.state.lockMask('a'));
    await settle();
    await openPatterns();
    const section = within(screen.getByRole('region', { name: /AML typologies/ }));
    await userEvent.click(section.getByRole('button', { name: 'Fan-out', expanded: false }));
    await settle();
    expect(section.getByRole('alert').textContent).toBe('B-secret is masked for your role. This pattern cannot be run.');
    expect(section.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(section.getByRole('button', { name: 'Run Fan-out' })).toHaveProperty('disabled', true);
    await userEvent.click(section.getByRole('button', { name: 'More: Fan-out' }));
    const run = screen.getByRole('menuitem', { name: /^Run/ });
    expect(run.getAttribute('aria-disabled')).toBe('true');
    expect(run.textContent).toContain('masked property');
    await userEvent.click(run);
    expect(screen.queryByRole('button', { name: 'Run pattern' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(section.getByRole('button', { name: 'Fan-out', expanded: true }));
    expect(section.getByRole('button', { name: 'Run Fan-out' })).toHaveProperty('disabled', true);
  });

  it('keeps the row’s Run off when the words cannot be read the next time it is opened', async () => {
    let calls = 0;
    const kit = await patternsWorkspace({ list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN] } }), preview: async () => (++calls === 1 ? MIXED : { ok: false, failure: failure('NETWORK_UNAVAILABLE') }) });
    act(() => kit.state.lockMask('a'));
    await settle();
    await openPatterns();
    const section = () => within(screen.getByRole('region', { name: /AML typologies/ }));
    await userEvent.click(section().getByRole('button', { name: 'Fan-out', expanded: false }));
    await settle();
    expect(section().getByRole('button', { name: 'Run Fan-out' })).toHaveProperty('disabled', true);
    await userEvent.click(section().getByRole('button', { name: 'Fan-out', expanded: true }));
    await userEvent.click(section().getByRole('button', { name: 'Fan-out', expanded: false }));
    await settle();
    expect(calls).toBe(2);
    expect(section().getByRole('button', { name: 'Run Fan-out' })).toHaveProperty('disabled', true);
  });

  it('turns the row’s Run on again once masking is off', async () => {
    let refused = true;
    const kit = await patternsWorkspace({ list: async () => ({ ok: true, value: { ...listOf(), builtInDefinitions: [FAN] } }), preview: async () => (refused ? REFUSED : READY) });
    act(() => kit.state.setMask(true));
    await settle();
    await openPatterns();
    const section = () => within(screen.getByRole('region', { name: /AML typologies/ }));
    await userEvent.click(section().getByRole('button', { name: 'Fan-out', expanded: false }));
    await settle();
    expect(section().getByRole('button', { name: 'Run Fan-out' })).toHaveProperty('disabled', true);
    refused = false;
    act(() => kit.state.setMask(false));
    await settle();
    expect(section().getByRole('button', { name: 'Run Fan-out' })).toHaveProperty('disabled', false);
  });
});

describe('a further page refused for a masked condition', () => {
  it('stays refused while the pages read are turned back and forward, and is not asked again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    await runWorkspace({ runDefinition: async () => (++calls <= 2 ? { ok: true, value: definitionOk([`acc-${calls + 1}`], { nextCursor: `next-${calls}` }) } : RUN_REFUSED) });
    await ran();
    const next = () => inRun().getByRole('button', { name: /^Next/ });
    const press = async (button: HTMLElement) => {
      await userEvent.click(button);
      await settle();
    };
    await press(next());
    await press(next());
    expect(calls).toBe(3);
    expect(next()).toHaveProperty('disabled', true);
    await press(inRun().getByRole('button', { name: /Previous/ }));
    expect(alerts().join(' ')).toContain('B-secret is masked');
    expect(next()).toHaveProperty('disabled', false);
    await press(next());
    expect(next()).toHaveProperty('disabled', true);
    expect(calls).toBe(3);
  });

  it('keeps the page read and offers no further one', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    await runWorkspace({ runDefinition: async () => (++calls === 1 ? { ok: true, value: definitionOk(['acc-2'], { nextCursor: 'next' }) } : RUN_REFUSED) });
    await ran();
    await userEvent.click(inRun().getByRole('button', { name: /^Next/ }));
    await settle();
    expect(alerts().join(' ')).toContain('B-secret is masked');
    expect(inRun().queryByRole('button', { name: /^Next/ })).toBeNull();
    expect(inRun().getByText('1 match')).toBeTruthy();
    expect(calls).toBe(2);
  });
});

const SHARED_DEFINITION = { anchorType: 'c-a', steps: [{ relationshipTypes: ['k-6'], direction: 'out', arrivesAt: 'c-b', conditions: [{ on: 'neighbor', property: 'b-secret', op: 'eq', value: { kind: 'text', value: FULL_MASK } }] }] };
const PERSONAL = conditionsProfile();

describe('a saved pattern whose value was withheld, after a reveal', () => {
  async function opened(mask: 'revealed' | 'policy') {
    const item = listed({ id: ID, name: 'Alpha', askForStartingEntity: true, anchor: null, definition: SHARED_DEFINITION });
    const kit = await patternsWorkspace({
      profile: async () => ({ ok: true, value: PERSONAL }),
      patterns: { listPatterns: async () => ({ ok: true, value: { items: [item], nextCursor: null } }), runSavedPattern: async () => ({ ok: true, value: definitionOk(['acc-2']) }) },
      preview: async () => REFUSED,
    });
    act(() => {
      if (mask === 'policy') kit.state.lockMask('a');
      else {
        kit.state.setMaskRules(new Map([['a', 'revealable']]));
        kit.state.setMask(false);
      }
    });
    await settle();
    await openPatterns();
    act(() => loadGraph(kit.state, [typedNode('x-1', 'c-a')], []));
    await settle();
    await press('Run Alpha');
    return kit;
  }

  it('asks for no words of the stored mask, says why there are none, and runs the stored pattern by its id', async () => {
    const kit = await opened('revealed');
    expect(kit.previews).toHaveLength(0);
    expect(inRun().getByText(/A value of this pattern is hidden from you/)).toBeTruthy();
    expect(alerts()).toEqual([]);
    await userEvent.click(inRun().getByRole('combobox', { name: /^Start from: / }));
    await userEvent.click(within(screen.getByRole('listbox')).getAllByRole('option')[0] ?? document.body);
    expect(runButton().disabled).toBe(false);
    await userEvent.click(runButton());
    await settle();
    const [call] = kit.patternCalls.filter((entry) => entry.method === 'runSavedPattern');
    expect(call?.args[0]).toBe(ID);
    expect(JSON.stringify(call?.args)).not.toContain(FULL_MASK);
  });

  it('asks and is refused in words while the mask is on', async () => {
    const kit = await opened('policy');
    expect(kit.previews.length).toBeGreaterThan(0);
    expect(inRun().queryByText(/A value of this pattern is hidden from you/)).toBeNull();
    expect(runButton().disabled).toBe(true);
  });
});

/** A refusal that holds a masked condition and a problem of another kind. */
const MIXED: ApiResult<PatternPreviewResponse> = { ok: true, value: { status: 'invalid', problems: [{ path: ['steps', 0, 'conditions', 0, 'property'], code: 'personal-data-masked', property: 'n-b.b-secret' }, { path: ['steps', 0], code: 'not-filterable' }] } };

describe('what a refusal for a masked condition keeps from being saved', () => {
  const held = () => {
    let release: ((answer: ApiResult<PatternPreviewResponse>) => void) | undefined;
    return { preview: () => new Promise<ApiResult<PatternPreviewResponse>>((resolve) => (release = resolve)), release: async (answer: ApiResult<PatternPreviewResponse>) => {
      await act(async () => release?.(answer));
      await settle();
    } };
  };

  it('turns Save off beside a problem of another kind, and closes a save dialog opened before the answer came', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answer = held();
    const kit = await runWorkspace({ preview: answer.preview });
    await previewed();
    await userEvent.click(inRun().getByRole('button', { name: 'Save pattern…' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await answer.release(MIXED);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saveOff('Save pattern…')).toBe(true);
    expect(kit.patternCalls.filter((call) => call.method === 'savePattern')).toHaveLength(0);
  });

  it('keeps Save off while asking again and after an ask that failed, does not reopen the dialog, and turns it on after an answer without a masked condition', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const answer = held();
    await runWorkspace({ preview: answer.preview });
    await previewed();
    await userEvent.click(inRun().getByRole('button', { name: 'Save pattern…' }));
    await answer.release(MIXED);
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(inRun().getByRole('button', { name: 'Try again' }));
    await settle();
    expect(saveOff('Save pattern…')).toBe(true);
    await answer.release({ ok: false, failure: failure('NETWORK_UNAVAILABLE') });
    expect(saveOff('Save pattern…')).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(inRun().getByRole('button', { name: 'Try again' }));
    await settle();
    await answer.release(READY);
    expect(saveOff('Save pattern…')).toBe(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes the question of changing a shared pattern, and turns both ways of saving it off', async () => {
    const answer = held();
    const item = listed({ id: ID, name: 'Alpha', visibility: 'shared', askForStartingEntity: true, anchor: null, definition: { anchorType: 'c-a', steps: [{ relationshipTypes: ['k-1'], direction: 'out', arrivesAt: 'c-b' }] } });
    const kit = await patternsWorkspace({ profile: async () => ({ ok: true, value: PERSONAL }), preview: answer.preview, patterns: { listPatterns: async () => ({ ok: true, value: { items: [item], nextCursor: null } }) } });
    await openPatterns();
    await userEvent.click(screen.getByRole('button', { name: 'More: Alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change' }));
    await settle();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Preview/ })).toHaveProperty('disabled', false));
    await press('Preview');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes…' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await answer.release(MIXED);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saveOff('Save changes…')).toBe(true);
    expect(saveOff('Save as new…')).toBe(true);
    expect(kit.patternCalls.filter((call) => call.method === 'changePattern')).toHaveLength(0);
  });
});

describe('a refusal that names the property, where a shared pattern is changed or copied', () => {
  const PERSONAL_REFUSAL = { ok: false as const, failure: failure('INVALID_REQUEST', { reason: 'pattern-personal-condition', property: 'Person.phone' }) };
  const item = (ownedByYou: boolean) => listed({ id: ID, name: 'Alpha', visibility: 'shared', askForStartingEntity: true, anchor: null, definition: { anchorType: 'c-a', steps: [{ relationshipTypes: ['k-1'], direction: 'out', arrivesAt: 'c-b' }] }, ...(ownedByYou ? {} : { ownedByYou: false, owner: { name: 'Pat' } }) });

  it('says it in the question of changing for everyone and keeps the edits', async () => {
    const kit = await patternsWorkspace({ profile: async () => ({ ok: true, value: PERSONAL }), preview: async () => READY, patterns: { listPatterns: async () => ({ ok: true, value: { items: [item(true)], nextCursor: null } }), changePattern: async () => PERSONAL_REFUSAL } });
    await openPatterns();
    await userEvent.click(screen.getByRole('button', { name: 'More: Alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Change' }));
    await settle();
    await waitFor(() => expect(screen.getByRole('button', { name: /^Preview/ })).toHaveProperty('disabled', false));
    await press('Preview');
    await userEvent.click(screen.getByRole('button', { name: 'Save changes…' }));
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save for everyone' }));
    await settle();
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toContain('uses phone, which the mapping marks as personal data');
    expect(kit.previews).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Save changes…' })).toBeTruthy();
  });

  it('says it where a copy of someone else’s pattern is refused', async () => {
    await patternsWorkspace({ profile: async () => ({ ok: true, value: PERSONAL }), patterns: { listPatterns: async () => ({ ok: true, value: { items: [item(false)], nextCursor: null } }), copyPattern: async () => PERSONAL_REFUSAL } });
    await openPatterns();
    await userEvent.click(screen.getByRole('button', { name: 'More: Alpha' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Copy' }));
    await settle();
    expect(screen.getByRole('alert').textContent).toContain('uses phone, which the mapping marks as personal data');
  });
});

describe('the values a policy masked in a result', () => {
  const masked = 'J••• L•••';
  const answer = (maskedBy: 'policy' | 'request'): PatternRunResponse => {
    const base = definitionOk(['acc-2']);
    if (base.status !== 'ok') throw new Error('ok');
    const properties = [
      { key: 'holder', value: masked, dataClass: 'name' as const, masked: true, maskedBy },
      { key: 'p-1', value: 'v-1', dataClass: 'text' as const, masked: false },
    ];
    return { ...base, nodes: base.nodes.map((node) => (node.ref.stableId === 'acc-2' ? { ...node, properties } : node)) };
  };
  const profile = async () => {
    const value = builderProfile();
    const matched = value.entityTypes.slice(0, 1).map((type) => ({ ...type, type: 'kind-a', pii: ['holder'], keyProperties: ['holder'] }));
    return { ok: true as const, value: { ...value, entityTypes: [...value.entityTypes, ...matched] } };
  };
  async function ranMasked(maskedBy: 'policy' | 'request') {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const kit = await runWorkspace({ profile, runDefinition: async () => ({ ok: true, value: answer(maskedBy) }) });
    act(() => setMaskKeepingView(kit.state, true));
    await settle();
    await openBuilder();
    await ran();
    return within(inRun().getByRole('list', { name: 'Matches' }));
  }

  it('shows the key property the server masked, says who masked it, and that masked values are never matched on', async () => {
    const cards = await ranMasked('policy');
    expect(cards.getAllByRole('term').map((term) => [term.textContent, term.nextElementSibling?.textContent])).toEqual([['holder', `${masked} · masked by policy`]]);
    expect(inRun().getByText('Masked values are never used to match.')).toBeTruthy();
    expect(inRun().getByText('1 match')).toBeTruthy();
    expect(inRun().getByText('Exact')).toBeTruthy();
  });

  it.each([
    ['estimated', 'About 40 matches', 'Estimated'],
    ['lowerBound', 'At least 40 matches', 'Lower bound'],
    ['unknown', 'The number of matches is not known', undefined],
  ] as const)('keeps the label of an %s count beside the note, with a further page to read', async (quality, headline, chip) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const count = quality === 'unknown' ? { quality, scope: 'matches' as const } : { value: 40, quality, scope: 'matches' as const };
    const kit = await runWorkspace({ profile, runDefinition: async () => ({ ok: true, value: { ...answer('policy'), count, nextCursor: 'next' } }) });
    act(() => setMaskKeepingView(kit.state, true));
    await settle();
    await openBuilder();
    await ran();
    expect(inRun().getByText(headline)).toBeTruthy();
    if (chip !== undefined) expect(inRun().getByText(chip)).toBeTruthy();
    expect(inRun().getByText('Masked values are never used to match.')).toBeTruthy();
    expect(inRun().getByRole('button', { name: /^Next/ })).toHaveProperty('disabled', false);
  });

  it('shows nothing of a value marked as the policy’s mask that the server did not say it masked', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const base = answer('policy');
    if (base.status !== 'ok') throw new Error('ok');
    const unmasked = { ...base, nodes: base.nodes.map((node) => ({ ...node, properties: node.properties.map((property) => (property.key === 'holder' ? { ...property, value: 'canary-raw-value', masked: false } : property)) })) };
    const kit = await runWorkspace({ profile, runDefinition: async () => ({ ok: true, value: unmasked }) });
    act(() => setMaskKeepingView(kit.state, true));
    await settle();
    await openBuilder();
    await ran();
    expect(document.body.textContent).not.toContain('canary-raw-value');
    expect(inRun().queryByText('Masked values are never used to match.')).toBeNull();
  });

  it('shows the key property the policy masked beside another key property as it is', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const both = async () => {
      const value = (await profile()).value;
      return { ok: true as const, value: { ...value, entityTypes: value.entityTypes.map((type) => (type.type === 'kind-a' ? { ...type, keyProperties: ['holder', 'p-1'] } : type)) } };
    };
    const kit = await runWorkspace({ profile: both, runDefinition: async () => ({ ok: true, value: answer('policy') }) });
    act(() => setMaskKeepingView(kit.state, true));
    await settle();
    await openBuilder();
    await ran();
    const cards = within(inRun().getByRole('list', { name: 'Matches' }));
    expect(cards.getAllByRole('term').map((term) => [term.textContent, term.nextElementSibling?.textContent])).toEqual([['holder', `${masked} · masked by policy`], ['p-1', 'v-1']]);
  });

  it('keeps leaving out a value the person’s own request masked, with no note', async () => {
    const cards = await ranMasked('request');
    expect(cards.getAllByRole('term').map((term) => term.textContent)).toEqual(['p-1']);
    expect(inRun().queryByText('Masked values are never used to match.')).toBeNull();
    expect(inRun().queryByText(masked)).toBeNull();
  });
});
