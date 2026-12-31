import type { SourceProfile } from '@neburyx/contracts';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ClientState } from '../state/client-state.js';
import type { Position } from '../state/presentation-state.js';
import { useClientState, useLoadedGraph } from '../state/context.js';
import { useDisplayGraph } from './use-display-graph.js';
import { INSPECT_DRAWING, writeReadout } from '../dev/canvas-readout.js';
import { StateError } from '../state/errors.js';
import { drawnKeys, partitionEdges } from '../state/loaded-graph.js';
import { elementKey } from '../state/keys.js';
import { useStoreSelector } from '../state/store.js';
import { CHAT_SELECTION_NOTE, chatSelectionOf } from '../windows/chat-selection.js';
import { KEY_SCOPE_ATTRIBUTE } from '../workspace/key-binding-handler.js';
import { formatNumber, notDrawnLine } from '../workspace/scope-text.js';
import { buildScene } from './build-scene.js';
import { placementPositions } from '../groups/group-placement.js';
import { groupIdOfCard } from '../groups/group-keys.js';
import { groupScene } from '../groups/group-scene.js';
import { selectedInGroups } from '../groups/group-words.js';
import { useAggregateNodes } from './use-aggregate-nodes.js';
import { aggregateKey, parseAggregateKey, type AggregateNode } from '../workspace/aggregate-nodes.js';
import { placeNewEntities } from './incremental-layout.js';
import { runLayout } from './run-layout.js';
import { selectedEntities } from './hide-commands.js';
import { describeWalked } from './walk.js';
import { PHYSICS_MAX_ENTITIES } from './layout-constants.js';
import { usePhysics } from './use-physics.js';
import type { PhysicsLoop } from './physics-loop.js';
import { useCanvasCommandsHandle } from './canvas-commands.js';
import { captionFontsReady, loadCaptionFonts } from './fonts.js';
import { useCreateRenderer } from './renderer-context.js';
import { graphWithItems, pictureApart, type PictureCapture } from './masked-picture.js';
import { selectionAfterBox, type BoxSelection } from './box-selection.js';
import { applyClick, openContextMenu, replaceSelection } from './apply-click.js';
import type { CanvasEvents, CanvasRenderer, EntityMove, RightClick, Scene } from './scene.js';

export const RENDERER_UNAVAILABLE = 'RENDERER_UNAVAILABLE';
export const WALK_SENTENCE = 'Press Enter or Space to walk the entities and relationships, Escape to leave the walk.';

const NO_AGGREGATES: readonly AggregateNode[] = [];
const counted = (value: number, one: string, many: string): string => `${formatNumber(value)} ${value === 1 ? one : many}`;

/** A drag of an entity that is no longer held, or that was pinned meanwhile, is stale and changes nothing; the drag of a card moves the members of its group that are not pinned by the same offset. */
function applyMove(state: ClientState, move: EntityMove, cards: ReadonlyMap<string, Position>): void {
  const groupId = groupIdOfCard(move.id);
  if (groupId !== undefined) {
    const from = cards.get(move.id);
    const { groups, positions, pins } = state.presentation.view.getState();
    const members = groups.find((group) => group.id === groupId)?.members.filter((member) => !pins.has(member) && positions.has(member));
    if (from === undefined || members === undefined || members.length === 0) return;
    const moved = new Map(members.flatMap((member) => {
      const at = positions.get(member);
      return at === undefined ? [] : [[member, { x: at.x + move.position.x - from.x, y: at.y + move.position.y - from.y }] as const];
    }));
    state.presentation.setPositions(moved);
    return;
  }
  if (state.presentation.view.getState().pins.has(move.id)) return;
  try {
    state.presentation.setPosition(move.id, move.position);
  } catch (error) {
    if (!(error instanceof StateError) || error.code !== 'UNKNOWN_ELEMENT') throw error;
  }
}

function applyBox(state: ClientState, box: BoxSelection): void {
  // an aggregate node in the box is ignored: the loaded items in it are selected; so is anything that is not drawn
  const drawn = drawnKeys(state.visibleGraph());
  replaceSelection(state, selectionAfterBox(state.presentation.view.getState().selection, { ...box, ids: box.ids.filter((id) => parseAggregateKey(id) === undefined && drawn.has(id)) }));
}

const NO_STAND_INS: ReadonlyMap<string, string> = new Map();

export function GraphCanvas({ profile, view = 'fit' }: { readonly profile?: SourceProfile | undefined; readonly view?: Scene['view'] }) {
  const createRenderer = useCreateRenderer();
  const commands = useCanvasCommandsHandle();
  const state = useClientState();
  const loadedGraph = useLoadedGraph();
  const graph = useDisplayGraph();
  const positions = useStoreSelector(state.presentation.view, (current) => current.positions);
  const selection = useStoreSelector(state.presentation.view, (current) => current.selection);
  const pins = useStoreSelector(state.presentation.view, (current) => current.pins);
  const physicsOn = useStoreSelector(state.presentation.view, (current) => current.physics && current.layout === 'force');
  const withinPhysicsCap = graph.nodes.length <= PHYSICS_MAX_ENTITIES;
  const tool = useStoreSelector(state.presentation.view, (current) => current.tool);
  const walking = useStoreSelector(state.presentation.view, (current) => current.walking);
  const focused = useStoreSelector(state.presentation.view, (current) => current.focused);
  const chatKey = useStoreSelector(chatSelectionOf(state), (key) => key);
  const noted = useMemo(() => (chatKey === undefined || selection.size !== 1 || !selection.has(chatKey) ? undefined : { key: chatKey, text: CHAT_SELECTION_NOTE }), [chatKey, selection]);
  const moveNote = useStoreSelector(state.presentation.view, (current) => current.moveNote);
  const menuOpen = useStoreSelector(state.presentation.view, (current) => current.openMenu !== undefined);
  const source = useStoreSelector(state.investigation, (current) => current.sourceId);
  const investigation = useStoreSelector(state.investigation, (current) => current.id);
  const viewChange = useStoreSelector(state.presentation.view, (current) => current.viewChange);
  // A request for the view (fit it, or show the viewport from before focus) is served after the drawing it comes with; one held at mount is not served.
  const requestServed = useRef(viewChange);
  const groups = useStoreSelector(state.presentation.view, (current) => current.groups);
  const placed = useMemo(
    () => placeNewEntities({ ids: loadedGraph.nodes.map((node) => elementKey(node.ref)), links: loadedGraph.edges.map((edge) => [elementKey(edge.from), elementKey(edge.to)] as const), positions: placementPositions(positions, groups) }),
    [loadedGraph, positions, groups],
  );
  const allAggregates = useAggregateNodes(loadedGraph, profile);
  const offEntityTypes = useStoreSelector(state.presentation.view, (current) => current.typeFilter.offEntityTypes);
  const inFocus = useStoreSelector(state.presentation.view, (current) => current.neighborhoodFocus !== undefined);
  const aggregates = useMemo(() => {
    if (inFocus) return NO_AGGREGATES;
    if (graph === loadedGraph && offEntityTypes.size === 0) return allAggregates;
    const drawnNodes = new Set(graph.nodes.map((node) => elementKey(node.ref)));
    return allAggregates.filter((aggregate) => drawnNodes.has(aggregate.nodeKey) && !offEntityTypes.has(aggregate.neighborType));
  }, [allAggregates, graph, loadedGraph, offEntityTypes, inFocus]);
  const drawn = useMemo(() => buildScene(graph, placed.size === 0 ? positions : new Map([...positions, ...placed]), profile, selection, tool, source, view, pins, walking ? focused : undefined, true, aggregates, noted), [graph, positions, placed, profile, selection, tool, source, view, pins, walking, focused, aggregates, noted]);
  // A menu holding the focus only takes the ring off the walk element: the scene is the same one, so the drawing that follows is not a sign that the renderer works again.
  const walkAt = walking ? focused : undefined;
  const grouped = useMemo(() => groupScene(drawn, loadedGraph, groups, profile, walkAt), [drawn, loadedGraph, groups, profile, walkAt]);
  const cardPlaces = useRef<ReadonlyMap<string, Position>>(new Map());
  cardPlaces.current = new Map(grouped.entities.flatMap((entity) => (entity.group === undefined ? [] : [[entity.id, entity.position] as const])));
  const scene = useMemo(() => ({ ...grouped, investigation, focusRing: !menuOpen }), [grouped, investigation, menuOpen]);
  const lastDrawn = useRef<typeof drawn | undefined>(undefined);
  const sceneKeys = useMemo(() => aggregates.map((aggregate) => aggregateKey(aggregate.nodeKey, aggregate.neighborType)), [aggregates]);
  const spoken = useMemo(() => new Map(aggregates.map((aggregate) => [aggregateKey(aggregate.nodeKey, aggregate.neighborType), aggregate.spoken])), [aggregates]);
  const announcement = walking ? (scene.walkSaid ?? (scene.focused === undefined ? undefined : describeWalked(graph, profile, pins, scene.focused, spoken))) : undefined;
  const standIns = scene.standIns ?? NO_STAND_INS;
  const inGroups = [...scene.selection].filter((key) => groupIdOfCard(standIns.get(key) ?? '') !== undefined).length;

  useEffect(() => {
    state.presentation.setSceneItems(sceneKeys);
  }, [sceneKeys, state]);
  useEffect(() => {
    state.presentation.setStandIns(standIns);
  }, [standIns, state]);
  useEffect(() => {
    if (focused !== undefined && !drawnKeys(graph).has(focused) && !sceneKeys.includes(focused) && ![...standIns.values()].includes(focused)) state.presentation.forgetFocused();
  }, [graph, focused, state, sceneKeys, standIns]);

  // A menu opened from the walk holds the focus for a while and gives it back; if it closes with the focus elsewhere the walk is over.
  useEffect(() => {
    if (walking && !menuOpen && document.activeElement !== container.current) state.presentation.endWalk();
  }, [walking, menuOpen, state]);
  const container = useRef<HTMLDivElement>(null);
  const physicsLoop = useRef<PhysicsLoop | undefined>(undefined);
  const [renderer, setRenderer] = useState<CanvasRenderer | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const descriptionId = useId();

  useEffect(() => {
    let created: CanvasRenderer | undefined;
    let current = true;
    const whileMounted =
      <Arguments extends unknown[]>(act: (...given: Arguments) => void) =>
      (...given: Arguments): void => {
        if (current) act(...given);
      };
    try {
      created = createRenderer();
      const reported = created;
      const events: CanvasEvents = {
        viewport: whileMounted((viewport) => {
          state.presentation.setViewport(viewport);
          if (__DEV_TOOLS__ && container.current !== null) writeReadout(container.current, { ...reported.describe(), viewport });
        }),
        click: whileMounted((click) => applyClick(state, click)),
        box: whileMounted((box) => applyBox(state, box)),
        contextMenu: whileMounted((request) => openContextMenu(state, request)),
        move: whileMounted((move) => applyMove(state, move, cardPlaces.current)),
        dragging: whileMounted((id, position) => physicsLoop.current?.drag(id, position)),
        dragCancelled: whileMounted((id, start) => physicsLoop.current?.cancelDrag(id, start)),
        failed: whileMounted(() => setFailed(true)),
        resized: whileMounted(() => {
          if (__DEV_TOOLS__ && container.current !== null) writeReadout(container.current, { ...reported.describe(), viewport: reported.viewport() });
        }),
      };
      created.mount(container.current ?? undefined, events, state.presentation.view.getState().viewport);
      if (__DEV_TOOLS__ && container.current !== null) Reflect.set(container.current, INSPECT_DRAWING, () => reported.inspect());
    } catch {
      // the notice names the stable code; the library's own message is not shown
      current = false;
      created?.dispose();
      setFailed(true);
      return undefined;
    }
    const mounted = created;
    setFailed(false);
    setRenderer(mounted);
    return () => {
      mounted.dispose();
      current = false;
      setRenderer(undefined);
    };
  }, [createRenderer]);

  usePhysics({ state, renderer, enabled: physicsOn && withinPhysicsCap && !failed, graph, pins, scene, onFailure: () => setFailed(true), loopRef: physicsLoop });

  // The positions the entities had before the last layout run, until the drawing of its result has succeeded: a drawing that fails puts them back.
  const beforeLayout = useRef<ReadonlyMap<string, Position> | undefined>(undefined);
  // After a layout whose drawing failed has been rolled back, the drawing of the restored positions must not clear the notice.
  const keepNotice = useRef(false);
  const layoutNow = useCallback((): void => {
    const loaded = state.visibleGraph();
    const { positions: stored, pins: held, layout, layoutDirection } = state.presentation.view.getState();
    const next = runLayout({
      layout,
      direction: layoutDirection,
      selected: selectedEntities(state),
      ids: loaded.nodes.map((node) => elementKey(node.ref)),
      links: partitionEdges(loaded).drawable.map((edge) => [elementKey(edge.from), elementKey(edge.to)] as const),
      positions: stored,
      pinned: held,
    });
    if (next.size === 0) {
      state.presentation.applyLayout(next);
      return;
    }
    beforeLayout.current = new Map([...next.keys()].flatMap((id) => {
      const position = stored.get(id);
      return position === undefined ? [] : [[id, position] as const];
    }));
    state.presentation.applyLayout(next);
  }, [state]);

  const capture = useRef<() => PictureCapture>(() => {
    throw new Error('not drawn');
  });
  capture.current = () => {
    const held = { graph, profile, tool, source, pins, aggregates };
    const entities = new Set(held.graph.nodes.map((node) => elementKey(node.ref)));
    const places = new Map([...(renderer?.positions() ?? [])].filter(([key]) => entities.has(key)));
    return {
      graph: held.graph,
      draw: async (items, bounds) => await pictureApart(createRenderer, buildScene(graphWithItems(held.graph, items), places, held.profile, new Set(), held.tool, held.source, 'as-drawn', held.pins, undefined, true, held.aggregates), bounds),
    };
  };
  useEffect(() => (renderer === undefined || failed ? undefined : commands.attach(renderer, () => setFailed(true), layoutNow, () => capture.current())), [renderer, failed, commands, layoutNow]);

  useEffect(() => {
    if (renderer === undefined) return undefined;
    let current = true;
    const draw = (): void => {
      if (!current) return;
      try {
        renderer.draw(scene, state.presentation.view.getState().viewport);
        const asked = state.presentation.view.getState().viewChange;
        if (asked !== undefined && asked !== requestServed.current) {
          requestServed.current = asked;
          if (asked.show === 'fit') renderer.fit(true);
          else if ('around' in asked.show) renderer.fitAround(asked.show.around, asked.show.clearOfX);
          else if (asked.show.viewport === undefined) renderer.fit();
          else renderer.show(asked.show.viewport);
        }
        const ringOnly = lastDrawn.current === drawn;
        lastDrawn.current = drawn;
        beforeLayout.current = undefined;
        if (placed.size > 0) state.presentation.setPositions(placed);
        if (__DEV_TOOLS__ && container.current !== null) writeReadout(container.current, { ...renderer.describe(), viewport: renderer.viewport(), drawn: { positions: renderer.positions(), pinned: state.presentation.view.getState().pins, focused: scene.focused } });
        if (keepNotice.current) keepNotice.current = false;
        else if (!ringOnly) setFailed(false);
      } catch {
        // the notice names the stable code; the library's own message is not shown
        const previous = beforeLayout.current;
        beforeLayout.current = undefined;
        if (previous !== undefined) {
          // the fit that came with the layout is not served after the rollback
          requestServed.current = state.presentation.view.getState().viewChange;
          keepNotice.current = true;
          state.presentation.setPositions(previous);
        }
        setFailed(true);
      }
    };
    if (captionFontsReady()) draw();
    else void loadCaptionFonts().then(draw, draw);
    return () => {
      current = false;
    };
  }, [renderer, scene, drawn, placed, state, viewChange]);

  return (
    <>
      <div
        ref={container}
        className="graph-canvas"
        role="application"
        tabIndex={0}
        aria-label="Graph canvas"
        aria-describedby={descriptionId}
        {...{ [KEY_SCOPE_ATTRIBUTE]: 'canvas' }}
        onBlur={() => {
          state.presentation.announceMove(undefined);
          if (state.presentation.view.getState().openMenu === undefined) state.presentation.endWalk();
        }}
        // the renderer blurs the focused element on a mouse press, and a script focus would draw the keyboard ring unless it says it should not
        onMouseUp={(event) => event.currentTarget.focus({ preventScroll: true, focusVisible: false })}
      />
      <p id={descriptionId} className="visually-hidden">
        {counted(graph.nodes.length, 'entity', 'entities')} and {counted(graph.edges.length, 'relationship', 'relationships')} loaded
        {scene.omitted === 0 ? '' : `; ${notDrawnLine(scene.omitted)}`}
        {aggregates.length === 0 ? '' : `; ${counted(aggregates.length, 'aggregate node', 'aggregate nodes')} for relationships not loaded`}
        {scene.selection.size === 0 ? '' : `; ${formatNumber(scene.selection.size)} selected`}
        {inGroups === 0 ? '' : `; ${selectedInGroups(inGroups)}`}
        {scene.pinned.size === 0 ? '' : `; ${formatNumber(scene.pinned.size)} pinned`}
        . {WALK_SENTENCE}
      </p>
      <p role="status" aria-live="polite" className="visually-hidden">
        {moveNote === undefined ? announcement : <span key={moveNote.serial}>{moveNote.text}</span>}
      </p>
      {failed ? (
        <p role="alert" className="canvas-notice">
          {RENDERER_UNAVAILABLE}
        </p>
      ) : null}
    </>
  );
}
