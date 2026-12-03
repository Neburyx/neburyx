import { useEffect, useId, useRef, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useClientState } from '../state/context.js';
import { createStore, readable, useStoreSelector } from '../state/store.js';
import { KEY_SCOPE_ATTRIBUTE } from './key-binding-handler.js';
import { useKeyBindingRegistry, useKeyBindings, type KeyGroup } from './key-binding-registry.js';
import { matchesKeys, type Platform } from './key-spec.js';
import { useWorkspacePresence } from './workspace-presence.js';
import { UiIcon } from '../shell/ui-icon.js';
import type { UiIconName } from '../shell/ui-icon-shapes.js';

const SHEET_TITLE = 'Keyboard shortcuts';
export const SHEET_FOOTNOTE = 'Shortcuts work on the selected node or relationship. Nothing loads until you choose it.';
/** The sentence about the pointer, after the footnote: ⌘ on a Mac, Ctrl elsewhere (a click gesture is not a key binding, so it is not a row). */
export const clickNote = (platform: Platform): string => `Click with ${platform === 'mac' ? '⌘' : 'Ctrl'} held or Shift to add or remove one item.`;
export const SHORTCUTS_BINDING_ID = 'shortcuts';

const GROUPS: readonly { readonly id: KeyGroup; readonly title: string }[] = [
  { id: 'tools', title: 'TOOLS' },
  { id: 'selection', title: 'SELECTION' },
  { id: 'actions', title: 'ACTIONS' },
  { id: 'view', title: 'VIEW' },
];

/** The key symbols a chip draws as icons, since the monospace font has none of them. */
const KEY_ICONS: Readonly<Record<string, UiIconName>> = { '⌘': 'key-cmd', '⇧': 'key-shift', '⌥': 'key-option', '⌫': 'key-delete', '↵': 'key-return' };

type KeyRun = { readonly text: string } | { readonly symbol: string; readonly icon: UiIconName };

function runsOf(shown: string): KeyRun[] {
  const runs: KeyRun[] = [];
  for (const character of shown) {
    const icon = KEY_ICONS[character];
    const last = runs.at(-1);
    if (icon !== undefined) runs.push({ symbol: character, icon });
    else if (last !== undefined && 'text' in last) runs[runs.length - 1] = { text: last.text + character };
    else runs.push({ text: character });
  }
  return runs;
}

/** One chip of keys: each key symbol drawn as its icon, with the symbol kept as hidden text, so the chip reads and copies as the keys it shows. */
function KeyChip({ shown }: { readonly shown: string }) {
  return (
    <kbd className="sheet-key">
      {runsOf(shown).map((run, index) =>
        'text' in run ? (
          run.text
        ) : (
          <span key={index} className="sheet-key-symbol">
            <span className="visually-hidden">{run.symbol}</span>
            <UiIcon name={run.icon} />
          </span>
        ),
      )}
    </kbd>
  );
}

const WORKSPACE_ALWAYS_SHOWN = readable(createStore(true));

/** The parts of the page the sheet covers: the workspace, and the pages of the shell. */
const BEHIND = `[${KEY_SCOPE_ATTRIBUTE}="workspace"], .page-shell`;

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

function Sheet() {
  const state = useClientState();
  const registry = useKeyBindingRegistry();
  const presence = useWorkspacePresence();
  const inWorkspace = useStoreSelector(presence?.shown ?? WORKSPACE_ALWAYS_SHOWN, (shown) => shown);
  const bindings = useKeyBindings().filter((binding) => inWorkspace || binding.scope === 'app');
  const dialog = useRef<HTMLDivElement>(null);
  const title = useId();
  const close = (): void => state.presentation.setSheetOpen(false);

  useEffect(() => {
    const returnTo = document.activeElement;
    const behind = [...document.querySelectorAll(BEHIND)];
    for (const part of behind) part.setAttribute('inert', '');
    dialog.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    return () => {
      for (const part of behind) part.removeAttribute('inert');
      if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    const opener = bindings.find((binding) => binding.id === SHORTCUTS_BINDING_ID);
    if (opener?.specs.some((spec) => matchesKeys(spec, event, registry.platform)) === true) {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...(dialog.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const first = focusable[0];
    const last = focusable.at(-1);
    if (first === undefined || last === undefined) return;
    const active = document.activeElement;
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    } else if (!(active instanceof HTMLElement) || active === dialog.current || !dialog.current?.contains(active)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  };

  return (
    <div
      className="sheet-scrim"
      onMouseDown={(event) => {
        // a press outside the dialog must not send the focus to the page body, where the workspace keys would run
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        dialog.current?.focus();
      }}
    >
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1} ref={dialog} onKeyDown={onKeyDown}>
        <div className="sheet-title">
          <h2 id={title} className="sheet-heading">
            {SHEET_TITLE}
          </h2>
          <button type="button" className="sheet-close" aria-label="Close" onClick={close}>
            <UiIcon name="close" />
          </button>
        </div>
        <div className="sheet-columns">
          {GROUPS.map((group) => {
            const rows = bindings.filter((binding) => binding.group === group.id);
            if (rows.length === 0) return null;
            return (
              <section key={group.id} className="sheet-group" aria-label={group.title}>
                <h3 className="sheet-group-title" aria-hidden="true">
                  {group.title}
                </h3>
                {rows.map((binding) => (
                  <div key={binding.id} className="sheet-row">
                    <span className="sheet-label">{binding.label}</span>
                    <span className="sheet-keys">
                      {binding.shown.map((shown) => (
                        <KeyChip key={shown} shown={shown} />
                      ))}
                    </span>
                  </div>
                ))}
              </section>
            );
          })}
        </div>
        <p className="sheet-footnote">
          <span>{SHEET_FOOTNOTE}</span> <span>{clickNote(registry.platform)}</span>
        </p>
      </div>
    </div>
  );
}

/** The dialog that lists the registered key bindings, opened by its own binding and closed by Esc, its close button or the same keys again. */
export function ShortcutSheet() {
  const state = useClientState();
  const open = useStoreSelector(state.presentation.view, (current) => current.sheetOpen);
  return open ? createPortal(<Sheet />, document.body) : null;
}
