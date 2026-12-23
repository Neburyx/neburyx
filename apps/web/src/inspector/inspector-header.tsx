import { useRef, useState } from 'react';
import type { GraphNode } from '@neburyx/contracts';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { useClientState, useSessionMask } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { copiedIdOf } from '../workspace/copy-ids.js';
import { useMenuItems } from '../workspace/menu-registry.js';
import { useDrawnSelectionActions, useFocusKeptIn } from '../workspace/selection-actions.js';
import { MORE_ACTIONS } from './copy.js';
import { entityLinkHref, offersEntityLink, OPEN_SOURCE_RECORD, SourceRecordLink } from '../workspace/source-link.js';
import { propertyText } from './property-text.js';
import { cutOf, cutText, TITLE_CUT_LINE, titleCutLabelOf } from '../cut/cut-label.js';

const HEADER_ACTIONS: readonly string[] = ['expand', 'pin', 'hide'];
const HIDE_ACTION = 'hide';
const EXPAND_ACTION = 'expand';
const PIN_ACTION = 'pin';
/** The node menu's items that the header's controls already are. */
const HEADER_MENU_ITEMS: readonly string[] = ['expand-neighbors', 'pin-position', 'hide-from-view', 'open-source-record'];

function focusCanvas(): void {
  document.querySelector<HTMLElement>('.graph-canvas')?.focus({ preventScroll: true });
}

interface Props {
  readonly node: GraphNode;
  readonly keyOf: string;
  readonly typeName: string;
  readonly closeLabel: string;
  readonly onClose: () => void;
}

export function InspectorHeader({ node, keyOf, typeName, closeLabel, onClose }: Props) {
  const state = useClientState();
  const profile = useProfileWhenProvided();
  const mask = useSessionMask();
  const actions = useDrawnSelectionActions(state);
  const menuItems = useMenuItems('node');
  const controls = useRef<HTMLDivElement>(null);
  useFocusKeptIn(controls, actions);
  const pins = useStoreSelector(state.presentation.view, (current) => current.pins);
  const [note, setNote] = useState<{ readonly key: string; readonly text: string } | undefined>(undefined);
  const entityType = profile?.entityTypes.find((entry) => entry.type === node.ref.entityType);
  const stateProperty = entityType?.stateProperty ?? undefined;
  const status = stateProperty === undefined ? undefined : node.properties.find((property) => property.key === stateProperty);
  const buttons = actions.filter((action) => HEADER_ACTIONS.includes(action.id));
  const hasMenu = menuItems.some((item) => !HEADER_MENU_ITEMS.includes(item.id));
  const id = copiedIdOf(node, profile, mask);
  return (
    <header className="inspector-header">
      <div className="inspector-heading">
        <div className="inspector-titles">
          <p className="inspector-caption">{typeName}</p>
          <h2 className="inspector-title">{cutOf(node.display) === undefined ? node.display.title : cutText(node.display.title)}</h2>
          {cutOf(node.display) === undefined ? null : (
            <>
              <div className="inspector-cut-chip-row">
                <span className="badge cut-chip">{titleCutLabelOf(node.display)}</span>
              </div>
              <p className="cut-line inspector-cut-line">{TITLE_CUT_LINE}</p>
            </>
          )}
          <code className="inspector-ref">{id}</code>
          {offersEntityLink(profile, node.ref, mask) ? <SourceRecordLink href={entityLinkHref(node.ref, mask, state.revealOf(node.ref.sourceId) !== undefined)} className="inspector-open-record">{OPEN_SOURCE_RECORD}</SourceRecordLink> : null}
        </div>
        <button type="button" className="legend-close inspector-captioned-close" aria-label={closeLabel} onClick={onClose}>
          <span className="icon icon-clear" aria-hidden="true" />
        </button>
      </div>
      {status === undefined || stateProperty === undefined ? null : (
        <p className="inspector-status">
          <span className="inspector-status-value">{propertyText(status)}</span>
          <span className="inspector-status-caption">{`${stateProperty} from source`}</span>
        </p>
      )}
      <div ref={controls} className="inspector-actions">
        {buttons.map((action) => {
          const label = typeof action.label === 'function' ? action.label([keyOf], state) : action.label;
          const filled = action.id === EXPAND_ACTION;
          return (
            <button
              key={action.id}
              type="button"
              className={filled ? 'primary inspector-expand' : 'inspector-icon-action'}
              aria-label={filled ? undefined : label}
              title={filled ? undefined : label}
              data-pinned={action.id === PIN_ACTION ? pins.has(keyOf) : undefined}
              onClick={() => {
                const text = action.run([keyOf]);
                setNote(typeof text === 'string' && text !== '' ? { key: keyOf, text } : undefined);
                if (action.id === HIDE_ACTION) focusCanvas();
              }}
            >
              {filled ? label : action.icon}
            </button>
          );
        })}
        {hasMenu ? (
          <button
            type="button"
            className="inspector-icon-action inspector-more"
            aria-label={MORE_ACTIONS}
            aria-haspopup="menu"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              state.presentation.setOpenMenu({ kind: 'node', key: keyOf, x: box.left, y: box.bottom, leaveOut: HEADER_MENU_ITEMS });
            }}
          >
            <span aria-hidden="true">···</span>
          </button>
        ) : null}
      </div>
      {note?.key === keyOf ? (
        <p className="inspector-note" role="status">
          {note.text}
        </p>
      ) : null}
    </header>
  );
}
