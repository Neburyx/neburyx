import { useMemo, useRef } from 'react';
import type { BuiltInDefinition, ListedPattern, TemplateListResponse } from '@neburyx/contracts';
import { failureView } from '../copy.js';
import { EmptyMine, ListUnreadable, ReasonSentences } from '../run/state-views.js';
import type { ApiFailure } from '../../api/client.js';
import { savedSummary } from './list-model.js';
import { RowMenu, type MenuEntry } from './row-menu.js';
import { TypologyRows, type TypologyActions } from './typology-rows.js';
import type { ApiClient } from '../../api/client.js';
import { SAVED_COPY } from './saved-copy.js';
import { legendGlyph } from '../../workspace/legend-panel.js';
import { usePatternRoleWhenProvided, type PatternRole } from '../../shell/shell-data.js';
import { controlsOf, countText, kindLineOf, lastRunText } from './saved-model.js';
import type { SavedList } from './use-saved-patterns.js';
import { READING_AGAIN } from '../../waiting-copy.js';
import { WaitingLine } from '../../waiting.js';
import { RereadFailure } from './reread-failure.js';

type Preset = TemplateListResponse['presets'][number];

export interface RowActions {
  readonly run: (item: ListedPattern) => void;
  readonly runPreset: (preset: Preset) => void;
  readonly rename: (item: ListedPattern) => void;
  readonly copy: (item: ListedPattern) => void;
  readonly remove: (item: ListedPattern) => void;
  readonly share: (item: ListedPattern) => void;
  readonly unshare: (item: ListedPattern) => void;
  readonly change: (item: ListedPattern) => void;
  readonly copyAndChange: (item: ListedPattern) => void;
  /** + New pattern, from the empty state of My patterns. */
  readonly newPattern: () => void;
}

/** Whether the list has no pattern of the person's own: the empty state shows, and it carries + New pattern. */
export const ownIsEmpty = (list: SavedList): boolean => list.state.phase === 'ready' && list.state.nextCursor === null && !list.state.items.some((item) => item.ownedByYou);

interface Props {
  readonly list: SavedList;
  readonly sourceName: string;
  /** The built-in patterns of the source, once read. */
  readonly presets: readonly Preset[] | undefined;
  /** The built-in definitions of the source, once read, with what the typology rows need to say their steps. */
  readonly definitions?: readonly BuiltInDefinition[] | undefined;
  readonly words?: { readonly client: ApiClient; readonly sourceId: string; readonly mask: boolean; readonly actions: TypologyActions } | undefined;
  readonly actions: RowActions;
  /** The display name of an entity type. */
  readonly nameOf: (type: string) => string;
  /** The label of the window of a built-in pattern, as the form writes it. */
  readonly windowOf?: (preset: Preset) => string;
  /** The icon key of an entity type, for the glyph on a built-in card. */
  readonly iconOf?: (type: string) => string;
  readonly newRef?: React.RefObject<HTMLButtonElement | null>;
  /** The built-in pattern chosen on its card, and its form with its result, drawn under the cards. */
  readonly selectedPresetId?: string | undefined;
  readonly presetPanel?: React.ReactNode;
}

/**
 * The one list of the Patterns panel: three sections: the built-in patterns, the person's own and those shared on the source, each with its count and its rows, then the footnote.
 * A section whose list has more pages says so and keeps Load more.
 */
export function SavedList({ list, sourceName, presets, definitions, words, actions, nameOf, windowOf, iconOf, newRef, selectedPresetId, presetPanel }: Props) {
  const state = list.state;
  const items = state.phase === 'ready' ? state.items : undefined;
  const more = state.phase === 'ready' && state.nextCursor !== null;
  const mine = useMemo(() => (items ?? []).filter((item) => item.ownedByYou), [items]);
  const shared = useMemo(() => (items ?? []).filter((item) => !item.ownedByYou), [items]);
  const builtIn = useRef<HTMLHeadingElement>(null);
  const groups = useMemo(() => groupsOf(definitions), [definitions]);
  const role = usePatternRoleWhenProvided();
  const writer = role === 'writer';
  return (
    <div className="pattern-list" aria-busy={state.phase === 'ready' && state.rereading === true ? true : undefined}>
      {groups.named.length > 0 && groups.general.length === 0 && presets?.length === 0 ? null : (
      <Section id="built-in" label={groups.named.length === 0 ? SAVED_COPY.builtIn : `${SAVED_COPY.builtIn} · ${SAVED_COPY.builtInGeneral}`} count={presets === undefined ? undefined : String(presets.length + groups.general.length)} headingRef={builtIn}>
        {words === undefined || groups.general.length === 0 ? null : <TypologyRows items={groups.general} client={words.client} sourceId={words.sourceId} sourceName={sourceName} mask={words.mask} actions={words.actions} />}
        {presets === undefined ? null : <BuiltInRows presets={presets} actions={actions} hasOthers={groups.general.length > 0} selectedId={selectedPresetId} iconOf={iconOf} />}
        {presetPanel}
      </Section>
      )}
      {groups.named.map((group, index) => (
        <Section key={group.name} id={`built-in-group-${index}`} label={`${SAVED_COPY.builtIn} · ${group.name}`} count={String(group.items.length)}>
          {words === undefined ? null : <TypologyRows items={group.items} client={words.client} sourceId={words.sourceId} sourceName={sourceName} mask={words.mask} actions={words.actions} />}
        </Section>
      ))}
      {state.phase === 'failed' ? (
        <ListUnreadable failure={state.failure} sourceName={sourceName} retry={list.reload} />
      ) : state.phase === 'loading' ? (
        <p className="search-panel-note" role="status">
          {SAVED_COPY.loading}
        </p>
      ) : (
        <>
          {state.cursorReset ? (
            <p className="search-panel-note" role="status">
              {SAVED_COPY.cursorReset}
            </p>
          ) : null}
          {state.rereading === true ? <WaitingLine word={READING_AGAIN} /> : null}
          {state.rereadFailure === undefined ? null : <RereadFailure failure={state.rereadFailure} place="panel" retry={list.reload} />}
          {!writer && mine.length === 0 ? null : (
            <Section id="mine" label={SAVED_COPY.mine} count={countText(mine.length, more)}>
              {mine.length === 0 && !more ? <EmptyMine newRef={newRef} onNew={actions.newPattern} onSeeBuiltIn={() => builtIn.current?.focus()} /> : <SavedRows items={mine} empty={SAVED_COPY.emptyMine} presets={presets} actions={actions} nameOf={nameOf} windowOf={windowOf} role={role} />}
            </Section>
          )}
          <Section id="shared" label={SAVED_COPY.shared} count={countText(shared.length, more)}>
            <SavedRows items={shared} empty={SAVED_COPY.emptyShared} presets={presets} actions={actions} nameOf={nameOf} windowOf={windowOf} role={role} />
          </Section>
          {state.moreFailure === undefined ? null : (
            <p className="patterns-error" role="alert">
              {failureView(state.moreFailure, sourceName).text}
            </p>
          )}
          {state.nextCursor === null ? null : (
            <div className="patterns-actions">
              <button type="button" className="secondary" disabled={state.loadingMore} aria-busy={state.loadingMore ? true : undefined} onClick={list.loadMore}>
                {SAVED_COPY.loadMore}
              </button>
            </div>
          )}
        </>
      )}
      {writer ? <p className="search-panel-note">{SAVED_COPY.footnote}</p> : null}
    </div>
  );
}

/** The built-in definitions, in the sections their mappings name (in the order first named) and, with no group or the group "general", in the general section with the built-in templates. */
export function groupsOf(definitions: readonly BuiltInDefinition[] | undefined): { readonly named: readonly { readonly name: string; readonly items: readonly BuiltInDefinition[] }[]; readonly general: readonly BuiltInDefinition[] } {
  const named = new Map<string, BuiltInDefinition[]>();
  const general: BuiltInDefinition[] = [];
  for (const item of definitions ?? []) {
    if (item.group === undefined || item.group.trim().toLowerCase() === SAVED_COPY.builtInGeneral) general.push(item);
    else named.set(item.group, [...(named.get(item.group) ?? []), item]);
  }
  return { named: [...named].map(([name, items]) => ({ name, items })), general };
}

function Section({ id, label, count, headingRef, children }: { readonly id: string; readonly label: string; readonly count: string | undefined; readonly headingRef?: React.RefObject<HTMLHeadingElement | null>; readonly children: React.ReactNode }) {
  const heading = `pattern-section-${id}`;
  return (
    <section className="pattern-section" aria-labelledby={heading}>
      <h3 className="pattern-section-heading" id={heading} tabIndex={headingRef === undefined ? undefined : -1} ref={headingRef}>
        {count === undefined ? label : `${label} · ${count}`}
      </h3>
      {children}
    </section>
  );
}

function BuiltInRows({ presets, actions, hasOthers, selectedId, iconOf }: { readonly presets: readonly Preset[]; readonly actions: RowActions; readonly hasOthers: boolean; readonly selectedId: string | undefined; readonly iconOf: Props['iconOf'] }) {
  if (presets.length === 0) return hasOthers ? null : <p className="search-panel-note">{SAVED_COPY.noBuiltIn}</p>;
  return (
    <ul className="pattern-rows">
      {presets.map((preset) => (
        <li key={preset.id} className="pattern-row pattern-option" data-selected={selectedId === preset.id}>
          <h4 className="pattern-row-name">
            <button type="button" className="pattern-card-button" aria-pressed={selectedId === preset.id} onClick={() => actions.runPreset(preset)}>
              {iconOf === undefined ? null : <img src={legendGlyph(iconOf(preset.bind['attribute'] ?? preset.bind['target'] ?? preset.bind['anchor'] ?? ''))} alt="" className="pattern-card-glyph" />}
              <span className="pattern-card-name">{preset.name}</span>
              {selectedId === preset.id ? (
                <span className="icon icon-check pattern-card-check" aria-hidden="true" />
              ) : null}
            </button>
          </h4>
        </li>
      ))}
    </ul>
  );
}

function SavedRows({ items, empty, presets, actions, nameOf, windowOf, role }: { readonly items: readonly ListedPattern[]; readonly empty: string; readonly presets: Props['presets']; readonly actions: RowActions; readonly nameOf: Props['nameOf']; readonly windowOf: Props['windowOf']; readonly role: PatternRole }) {
  if (items.length === 0) return <p className="search-panel-note">{empty}</p>;
  return (
    <ul className="pattern-rows">
      {items.map((item) => (
        <SavedRow key={item.id} item={item} summary={savedSummary(item, presets, nameOf, windowOf)} kindName={item.kind === 'preset-run' ? kindLineOf(item, presets) : undefined} actions={actions} role={role} />
      ))}
    </ul>
  );
}

/** The items after Run for a person whose role may run patterns only: each is there, says so and does nothing. */
function viewerEntries(item: ListedPattern): MenuEntry[] {
  const off = (key: string, label: string): MenuEntry => ({ key, label, onChoose: () => undefined, inert: SAVED_COPY.notForViewers, muted: true });
  return [
    { key: 'copy', label: SAVED_COPY.copy, onChoose: () => undefined, inert: SAVED_COPY.notForViewers, muted: true, inline: true },
    { key: 'viewer-note', note: SAVED_COPY.viewerMenuNote },
    off('change', SAVED_COPY.change),
    off('rename', SAVED_COPY.rename),
    ...(item.ownedByYou ? [item.visibility === 'shared' ? off('unshare', SAVED_COPY.unshare) : off('share', SAVED_COPY.share)] : []),
    off('delete', SAVED_COPY.delete),
  ];
}

/** The menu of a row: the person's own pattern offers what the person may do, in the order of the frame; another person's shared pattern offers Run and Copy, and says what only its owner can do. A Viewer is offered Run only, and while the person's role is not known nothing but Run is shown. */
export function menuOf(item: ListedPattern, actions: RowActions, role: PatternRole): MenuEntry[] {
  const controls = controlsOf(item);
  const run = controls.run ? [{ key: 'run', label: SAVED_COPY.run, onChoose: () => actions.run(item) }] : [];
  if (role === 'viewer') return [...run, ...viewerEntries(item)];
  if (role === 'unknown') return run;
  if (!item.ownedByYou) {
    return [
      ...run,
      { key: 'copy', label: SAVED_COPY.copy, onChoose: () => actions.copy(item) },
      { key: 'owner-note', note: SAVED_COPY.ownedBy(item.owner.name) },
      { key: 'change', label: SAVED_COPY.change, onChoose: () => undefined, inert: SAVED_COPY.ownerOnly },
      { key: 'rename', label: SAVED_COPY.rename, onChoose: () => undefined, inert: SAVED_COPY.ownerOnly },
      { key: 'delete', label: SAVED_COPY.delete, onChoose: () => undefined, inert: SAVED_COPY.ownerOnly },
    ];
  }
  return [
    ...run,
    ...(controls.change ? [{ key: 'change', label: SAVED_COPY.change, onChoose: () => actions.change(item) }] : []),
    ...(controls.rename ? [{ key: 'rename', label: SAVED_COPY.rename, onChoose: () => actions.rename(item) }] : []),
    ...(controls.share ? [{ key: 'share', label: SAVED_COPY.share, onChoose: () => actions.share(item) }] : []),
    ...(controls.unshare ? [{ key: 'unshare', label: SAVED_COPY.unshare, onChoose: () => actions.unshare(item) }] : []),
    ...(controls.copy ? [{ key: 'copy', label: SAVED_COPY.copy, onChoose: () => actions.copy(item) }] : []),
    ...(controls.delete ? [{ key: 'delete', label: SAVED_COPY.delete, onChoose: () => actions.remove(item), danger: true }] : []),
  ];
}

function SavedRow({ item, summary, kindName, actions, role }: { readonly item: ListedPattern; readonly summary: string; readonly kindName: string | undefined; readonly actions: RowActions; readonly role: PatternRole }) {
  const controls = controlsOf(item);
  const reasons = item.availability.status === 'unavailable' ? item.availability.reasons : [];
  const reasonId = `pattern-row-${item.id}-reason`;
  return (
    <li className="pattern-row">
      <div className="pattern-row-head">
        <h4 className="pattern-row-name">{item.name}</h4>
        <span className="pattern-row-badge">{item.visibility === 'shared' ? SAVED_COPY.sharedBadge : SAVED_COPY.privateBadge}</span>
        {item.availability.status === 'unavailable' ? <span className="pattern-row-flag">{SAVED_COPY.unavailable}</span> : null}
      </div>
      <p className="search-panel-note">
        {[kindName === undefined ? undefined : kindName, summary === '' ? undefined : summary, lastRunText(item), item.ownedByYou ? undefined : SAVED_COPY.sharedBy(item.owner.name)].filter((part): part is string => part !== undefined).join(' · ')}
      </p>
      {reasons.length === 0 ? null : (
        <div className="pattern-row-reasons" id={reasonId}>
          <ReasonSentences reasons={reasons} />
        </div>
      )}
      <div className="patterns-actions">
        <button type="button" className="primary" disabled={!controls.run} aria-label={`${SAVED_COPY.run} ${item.name}`} aria-describedby={controls.run ? undefined : reasonId} onClick={() => actions.run(item)}>
          {SAVED_COPY.run}
        </button>
        {role !== 'writer' || reasons.length === 0 || item.kind !== 'definition' ? null : item.ownedByYou ? (
          <button type="button" className="secondary" onClick={() => actions.change(item)}>
            {SAVED_COPY.changePattern}
          </button>
        ) : (
          <button type="button" className="secondary" onClick={() => actions.copyAndChange(item)}>
            {SAVED_COPY.copyAndChange}
          </button>
        )}
        <RowMenu name={item.name} items={menuOf(item, actions, role)} />
      </div>
    </li>
  );
}
