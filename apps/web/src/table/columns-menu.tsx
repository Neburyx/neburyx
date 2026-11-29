import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useProfile, useProfileFailure, useProfileReload } from '../canvas/profile-context.js';
import { FailureBox } from '../failure-box.js';
import { RETRY_NAMES } from '../failure-copy.js';
import type { TableDensity, TableTab } from '../state/presentation-state.js';
import { useClientState } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import { COLUMN_COPY } from './column-copy.js';
import { columnsOfTab, isShown, propertySpec, type ColumnSpec } from './columns.js';
import type { PropertyColumn } from './property-columns.js';
import type { ListedTable } from './table-csv.js';
import { TableCsvSection } from './table-csv-section.js';

const TOOL_SELECTOR = `.tool-strip [aria-label="${COLUMN_COPY.tool}"]`;
/** How far the menu stands in from the canvas's right edge with nothing open there, and from a panel or the drawer's end beside a dock. */
const RIGHT_ALONE = 40;
const RIGHT_BESIDE = 16;

const focusTableTool = (): void => document.querySelector<HTMLElement>(TOOL_SELECTOR)?.focus();

/** The full name of a property, as its tip shows it when the row cuts it. */
const fullName = (property: PropertyColumn): string => `${property.label ?? property.key}${property.unit === undefined ? '' : ` (${property.unit})`}`;

/** What a property row's box is called: the label, the key and the unit. */
const accessibleName = (property: PropertyColumn): string => [property.label, property.key, property.unit].filter((part) => part !== undefined).join(', ');

interface TipPlace {
  readonly host: HTMLElement;
  readonly top: number;
  readonly right: number;
}

/** Where the tip of a cut property name stands: 8 px left of the menu, level with its row, in the canvas column. */
function tipPlaceOf(row: HTMLElement): TipPlace | undefined {
  const host = row.closest<HTMLElement>('.canvas-column');
  const menu = row.closest<HTMLElement>('.table-columns-menu');
  if (host === null || menu === null) return undefined;
  const hostBox = host.getBoundingClientRect();
  return { host, top: row.getBoundingClientRect().top - hostBox.top, right: hostBox.right - menu.getBoundingClientRect().left };
}

/** Whether a row stands in its list's view, where the list scrolls. */
function inView(row: HTMLElement): boolean {
  const list = row.closest<HTMLElement>('.table-columns-properties');
  if (list === null) return true;
  const box = row.getBoundingClientRect();
  const view = list.getBoundingClientRect();
  return box.bottom > view.top && box.top < view.bottom;
}

function ColumnRow({ spec, tab }: { readonly spec: ColumnSpec; readonly tab: TableTab }) {
  const state = useClientState();
  const choices = useStoreSelector(state.presentation.view, (current) => current.tableColumns);
  const row = useRef<HTMLLIElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  const [tip, setTip] = useState<TipPlace | undefined>(undefined);
  const property = spec.property;
  const show = (): void => {
    const shown = name.current;
    if (property !== undefined && shown !== null && row.current !== null && shown.scrollWidth > shown.clientWidth) setTip(tipPlaceOf(row.current));
  };
  const hide = (): void => setTip(undefined);
  // a scroll moves the row, also the one the browser makes to show a row focused by Tab, so the tip follows it, and goes once the row is out of the list's view
  const shown = tip !== undefined;
  useEffect(() => {
    if (!shown) return undefined;
    const follow = (): void => {
      const element = row.current;
      setTip(element === null || !inView(element) ? undefined : tipPlaceOf(element));
    };
    document.addEventListener('scroll', follow, true);
    return () => document.removeEventListener('scroll', follow, true);
  }, [shown]);
  return (
    <li ref={row} className="table-columns-row" data-always={spec.always === true ? '' : undefined} onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      <label>
        <input
          type="checkbox"
          checked={isShown(spec, choices, tab)}
          disabled={spec.always === true}
          {...(property === undefined ? {} : { 'aria-label': accessibleName(property) })}
          onChange={(event) => state.presentation.setTableColumn(tab, spec.id, event.currentTarget.checked)}
        />
        {property === undefined ? (
          <span className="table-columns-label">{spec.label}</span>
        ) : (
          <span className="table-columns-label table-columns-property" data-key={property.label === undefined ? '' : undefined}>
            <span ref={name} className="table-columns-name">
              {property.label ?? property.key}
            </span>
            {property.unit === undefined ? null : <span className="table-columns-unit">{` (${property.unit})`}</span>}
          </span>
        )}
      </label>
      {spec.always === true ? <span className="table-columns-always">{COLUMN_COPY.alwaysOn}</span> : null}
      {tip === undefined || property === undefined
        ? null
        : createPortal(
            <div role="tooltip" className="table-columns-tip" data-mono={property.label === undefined ? '' : undefined} style={{ top: tip.top, right: tip.right }}>
              {fullName(property)}
            </div>,
            tip.host,
          )}
    </li>
  );
}

const DENSITIES: readonly { readonly value: TableDensity; readonly label: string }[] = [
  { value: 'comfortable', label: COLUMN_COPY.comfortable },
  { value: 'compact', label: COLUMN_COPY.compact },
];

function DensityChoice() {
  const state = useClientState();
  const density = useStoreSelector(state.presentation.view, (current) => current.tableDensity);
  const name = useId();
  const labelId = useId();
  return (
    <>
      <p id={labelId} className="table-columns-density-label">
        {COLUMN_COPY.density}
      </p>
      <div role="radiogroup" aria-labelledby={labelId} className="table-columns-density">
        {DENSITIES.map((choice) => (
          <label key={choice.value} className="table-columns-segment" data-chosen={choice.value === density ? '' : undefined}>
            <input type="radio" className="visually-hidden" name={name} value={choice.value} checked={choice.value === density} onChange={() => state.presentation.setTableDensity(choice.value)} />
            {choice.label}
          </label>
        ))}
      </div>
    </>
  );
}

/** The properties of the tab, or the sentence that stands in their place: the profile not read, nothing loaded, or nothing mapped. */
function PropertySection({ properties, hasItems, captionId, tab }: { readonly properties: readonly PropertyColumn[]; readonly hasItems: boolean; readonly captionId: string; readonly tab: TableTab }) {
  const failure = useProfileFailure();
  const ready = useProfile() !== undefined;
  const reload = useProfileReload();
  const list = useRef<HTMLUListElement>(null);
  const sentence = useRef<HTMLParagraphElement>(null);
  // the failure Try again was pressed on, while that retry is still out
  const retried = useRef<object | undefined>(undefined);
  const settled = failure === undefined && (ready || !hasItems);
  // after a retry that worked, the focus goes where Try again stood: to the first property, or to the sentence that stands in the list's place; a retry that failed again is over too, so a later read leaves the focus alone
  useLayoutEffect(() => {
    if (retried.current === undefined) return;
    if (failure !== undefined && failure !== retried.current) retried.current = undefined;
    if (retried.current === undefined || !settled) return;
    retried.current = undefined;
    (list.current?.querySelector<HTMLElement>('input') ?? sentence.current)?.focus();
  });
  if (failure !== undefined) {
    return (
      // the page's notice strip announces this failure already, so the menu shows it without saying it a second time
      <FailureBox
        failure={failure}
        announced={false}
        retry={{
          name: RETRY_NAMES.sourceProfileForColumns,
          run: () => {
            retried.current = failure;
            reload();
          },
        }}
      />
    );
  }
  if (!hasItems)
    return (
      <p ref={sentence} className="table-columns-empty" tabIndex={-1}>
        {COLUMN_COPY.nothingLoaded}
      </p>
    );
  if (!ready) return null;
  if (properties.length === 0)
    return (
      <p ref={sentence} className="table-columns-empty" tabIndex={-1}>
        {COLUMN_COPY.noProperties}
      </p>
    );
  return (
    <ul ref={list} className="table-columns-list table-columns-properties" aria-labelledby={captionId}>
      {properties.map((property) => (
        <ColumnRow key={property.key} spec={propertySpec(property)} tab={tab} />
      ))}
    </ul>
  );
}

/** How far the menu stands from the canvas column's right edge: clear of a right-hand panel, or of the drawer's end beside a dock. */
function useMenuRight(lane: RefObject<HTMLElement | null>): number {
  const [right, setRight] = useState(RIGHT_ALONE);
  useLayoutEffect(() => {
    const column = lane.current?.closest<HTMLElement>('.canvas-column');
    const region = column?.querySelector<HTMLElement>(':scope > .canvas-region');
    const stage = column?.parentElement;
    if (column === null || column === undefined || region === null || region === undefined || stage === null || stage === undefined) return undefined;
    const measure = (): void => {
      const reserved = Number.parseFloat(region.style.getPropertyValue('--panel-reserved-right'));
      const docked = stage.querySelector(':scope > .panel-dock') !== null;
      setRight(reserved > 0 ? reserved + RIGHT_BESIDE : docked ? RIGHT_BESIDE : RIGHT_ALONE);
    };
    measure();
    const changes = new MutationObserver(measure);
    changes.observe(region, { attributes: true, attributeFilter: ['style'] });
    changes.observe(stage, { childList: true });
    return () => changes.disconnect();
  }, [lane]);
  return right;
}

/** `listed` is the table as listed now, which Copy and Export carry. */
export function ColumnsMenu({ properties, hasItems, listed }: { readonly properties: readonly PropertyColumn[]; readonly hasItems: boolean; readonly listed?: ListedTable }) {
  const state = useClientState();
  const tab = useStoreSelector(state.presentation.view, (current) => current.tableTab);
  const lane = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const captionId = useId();
  const right = useMenuRight(lane);
  const closeToTool = (): void => {
    state.presentation.setTableColumnsOpen(false);
    focusTableTool();
  };
  // on opening, the focus goes to the first box that can be changed
  useLayoutEffect(() => {
    menu.current?.querySelector<HTMLElement>('input[type="checkbox"]:not(:disabled)')?.focus();
  }, []);
  useEffect(() => {
    // the tool's own press toggles the menu, so it is not counted as a press outside
    const outside = (event: PointerEvent): void => {
      if (!(event.target instanceof Element)) return;
      if (menu.current?.contains(event.target) === true || event.target.closest(TOOL_SELECTOR) !== null) return;
      state.presentation.setTableColumnsOpen(false);
    };
    const keys = (event: KeyboardEvent): void => {
      if (!(event.target instanceof Element)) return;
      const onTool = event.target.closest(TOOL_SELECTOR) !== null;
      // Tab from the tool goes into the menu it opened, and Shift+Tab from × back to the tool; neither closes it
      if (event.key === 'Tab' && !event.shiftKey && onTool) {
        event.preventDefault();
        close.current?.focus();
        return;
      }
      if (event.key === 'Tab' && event.shiftKey && event.target === close.current) {
        event.preventDefault();
        focusTableTool();
        return;
      }
      // Esc closes the menu from inside it and from the tool that opened it
      if (event.key !== 'Escape') return;
      if (menu.current?.contains(event.target) !== true && !onTool) return;
      event.preventDefault();
      event.stopPropagation();
      closeToTool();
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', keys, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', keys, true);
    };
  });
  return (
    <div className="table-columns-lane" ref={lane} style={{ right }}>
      <div className="table-columns-menu" role="dialog" aria-labelledby={titleId} ref={menu}>
        <div className="table-columns-head">
          <h2 id={titleId} className="table-columns-title">
            {COLUMN_COPY.title}
          </h2>
          <button type="button" ref={close} className="table-columns-close" aria-label={COLUMN_COPY.close} onClick={closeToTool}>
            <span aria-hidden="true">×</span>
          </button>
        </div>
        <div className="table-columns-body">
          <ul className="table-columns-list">
            {columnsOfTab(tab).map((spec) => (
              <ColumnRow key={spec.id} spec={spec} tab={tab} />
            ))}
          </ul>
          <hr className="table-columns-divider" />
          <p id={captionId} className="table-columns-caption">
            {COLUMN_COPY.propertiesCaption}
          </p>
          <PropertySection properties={properties} hasItems={hasItems} captionId={captionId} tab={tab} />
          <hr className="table-columns-divider" />
          <DensityChoice />
          <TableCsvSection listed={listed} />
          <hr className="table-columns-divider" />
          <p className="table-columns-note">{COLUMN_COPY.propertiesNote}</p>
        </div>
      </div>
    </div>
  );
}
