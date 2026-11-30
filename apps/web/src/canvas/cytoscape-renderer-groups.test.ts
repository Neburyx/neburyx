import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardRing, type CardImage } from './card-marks.js';
import { createCytoscapeRenderer, type RendererCore as Core } from './cytoscape-renderer.js';
import type { CanvasEvents, Scene } from './scene.js';

beforeEach(() => void vi.spyOn(performance, 'now').mockReturnValue(0));
afterEach(() => vi.restoreAllMocks());

const NO_EVENTS: CanvasEvents = { viewport: () => undefined, click: () => undefined, box: () => undefined, contextMenu: () => undefined, move: () => undefined, failed: () => undefined };

function groupedScene(): Scene {
  return {
    entities: [
      { id: 'a', position: { x: 0, y: 0 }, look: { iconKey: 'generic' as const, line1: 'a', line2: 'Type' } },
      { id: 'b', position: { x: 200, y: 0 }, look: { iconKey: 'generic' as const, line1: 'b', line2: 'Type' } },
      { id: 'group:g1', position: { x: 100, y: 200 }, group: { id: 'g1', count: 3 }, look: { iconKey: 'generic' as const, line1: 'Kind D', line2: '3 loaded' } },
    ],
    relationships: [{ id: 'ab', from: 'a', to: 'group:g1', look: { aggregate: true, origin: 'stored' as const, label: '×2', badge: '×2' } }],
    profile: undefined,
    omitted: 0,
    selection: new Set<string>(),
    pinned: new Set<string>(),
    tool: 'select' as const,
    source: null,
    view: 'fit' as const,
  };
}

function mounted() {
  let core: Core | undefined;
  const renderer = createCytoscapeRenderer({ nextFrame: (callback) => callback(), onCore: (made) => void (core = made) });
  renderer.mount(undefined, NO_EVENTS, undefined);
  return { renderer, core: () => core };
}

describe('the Cytoscape renderer with groups', () => {
  it('draws the card as a node that can be dragged and is not an entity of the view: not counted, not in the positions, not among the aggregate nodes', () => {
    const { renderer, core } = mounted();
    renderer.draw(groupedScene());
    const card = core()?.getElementById('group:g1');
    expect(card?.data('group')).toBe(true);
    expect(card?.grabbable()).toBe(true);
    expect(card?.data('caption')).toBe('Kind D\n3 loaded');
    expect(renderer.describe()).toEqual({ entities: 2, relationships: 1 });
    expect([...renderer.positions().keys()].sort()).toEqual(['a', 'b']);
    expect(renderer.inspect().remainders).toEqual([]);
  });

  it('removes the card when the scene no longer holds them', () => {
    const { renderer, core } = mounted();
    renderer.draw(groupedScene());
    renderer.draw({ ...groupedScene(), entities: groupedScene().entities.filter((entity) => entity.group === undefined), relationships: [] });
    expect(core()?.getElementById('group:g1').empty()).toBe(true);
  });

  it('gives the card the badge of its count as an image and a second outline behind it in the style', () => {
    const { renderer, core } = mounted();
    renderer.draw(groupedScene());
    const images = core()?.getElementById('group:g1').style('background-image') ?? '';
    expect(decodeURIComponent(String(images))).toContain('>3</text>');
  });

  const pill = (lines: readonly string[]): CardImage => ({ uri: `data:text/plain,${encodeURIComponent(lines.join('|'))}`, x: 9.5, y: 43, width: 93, height: 18 });
  const marked = (changes: Partial<NonNullable<Scene['entities'][number]['group']>>, extra: Partial<Scene> = {}): Scene => {
    const scene = groupedScene();
    return { ...scene, ...extra, entities: scene.entities.map((entity) => (entity.group === undefined ? entity : { ...entity, group: { ...entity.group, ...changes } })) };
  };
  function painted() {
    let core: Core | undefined;
    const renderer = createCytoscapeRenderer({ nextFrame: (callback) => callback(), paintPill: pill, onCore: (made) => void (core = made) });
    renderer.mount(undefined, NO_EVENTS, undefined);
    const images = (): string => decodeURIComponent(String(core?.getElementById('group:g1').style('background-image') ?? ''));
    return { renderer, core: () => core, images };
  }

  it('gives a card with something selected its pill, takes it away with the selection, and draws no ring or selection on the card', () => {
    const { renderer, core, images } = painted();
    renderer.draw(marked({}));
    expect(renderer.inspect().cards).toEqual([{ id: 'group:g1', pill: [], ringed: false, ring: false, members: [], inside: [] }]);
    renderer.draw(marked({ selected: 1 }));
    expect(renderer.inspect().cards[0]?.pill).toEqual(['1 of 3 selected']);
    expect(images()).toContain('1 of 3 selected');
    expect(core()?.getElementById('group:g1').data('selected')).toBe(false);
    renderer.draw(marked({ selected: 3, inside: 2 }));
    expect(renderer.inspect().cards[0]?.pill).toEqual(['3 of 3 selected', '2 relationships selected']);
    renderer.draw(marked({ inside: 1 }));
    expect(renderer.inspect().cards[0]?.pill).toEqual(['1 relationship selected']);
    renderer.draw(marked({}));
    expect(images()).not.toContain('selected');
  });

  it('draws the walk’s ring on a card as an image, with no outline', () => {
    const { renderer, core, images } = painted();
    renderer.draw(marked({ selected: 1 }, { focused: 'group:g1' }));
    expect(renderer.inspect().cards[0]).toMatchObject({ ringed: true, ring: true });
    expect(images()).toContain('rx="20"');
    expect(parseFloat(core()?.getElementById('group:g1').style('outline-width') ?? '1')).toBe(0);
    renderer.draw(marked({ selected: 1 }, { focused: 'group:g1', focusRing: false }));
    expect(renderer.inspect().cards[0]?.ring).toBe(false);
  });

  it('draws a merged line that holds a selected relationship as selected, in the accent and a pixel wider', () => {
    const { renderer } = painted();
    renderer.draw(groupedScene());
    const plain = renderer.inspect().edges[0];
    const scene = groupedScene();
    renderer.draw({ ...scene, relationships: scene.relationships.map((line) => ({ ...line, look: { ...line.look, label: '×2 · 1 selected', badge: '×2 · 1 selected', holdsSelected: true as const } })) });
    const held = renderer.inspect().edges[0];
    expect(held).toMatchObject({ selected: true, label: '×2 · 1 selected', width: (plain?.width ?? 0) + 1, color: 'rgb(82,100,167)' });
    expect(plain?.selected).toBe(false);
  });

  it.each([
    ['no pill', undefined, { x: -12, y: -12, width: 136, height: 78 }],
    ['a pill of one line', { uri: '', x: 9.5, y: 43, width: 93, height: 18 }, { x: -12, y: -12, width: 136, height: 78 }],
    ['a wider pill of two lines', { uri: '', x: -12, y: 43, width: 136, height: 32 }, { x: -16, y: -12, width: 144, height: 91 }],
  ])('sizes the ring of a card with %s as the design draws it', (_case, held, expected) => {
    expect(cardRing(held)).toMatchObject(expected);
  });

  // a drawing with no surface places no relationship, so the midpoint is checked in the browser
  it('gives the box of an entity’s symbol and of a card with its pill, without their captions', () => {
    const renderer = createCytoscapeRenderer({ nextFrame: (callback) => callback(), paintPill: pill, canvasSize: () => ({ width: 800, height: 600 }) });
    renderer.mount(undefined, NO_EVENTS, undefined);
    renderer.draw(marked({}));
    const size = (key: string): [number, number] => {
      const box = renderer.boxOf(key);
      return [(box?.right ?? 0) - (box?.left ?? 0), (box?.bottom ?? 0) - (box?.top ?? 0)];
    };
    const zoom = renderer.inspect().viewport.zoom;
    const bare = size('group:g1');
    expect(bare[0]).toBeCloseTo(112 * zoom, 3);
    expect(bare[1]).toBeCloseTo(52 * zoom, 3);
    renderer.draw(marked({ selected: 1 }));
    // the pill ends 9 below the card
    expect(size('group:g1')[1]).toBeCloseTo((43 + 18) * zoom, 3);
    expect(size('a')[0]).toBeCloseTo(size('a')[1], 3);
    expect(renderer.boxOf('nothing')).toBeUndefined();
  });
});


describe('what the renderer gives for a development inspection of groups', () => {
  const node = (id: string): string => JSON.stringify(['node', 's', 't', id]);
  const edge = (id: string): string => JSON.stringify(['edge', 's', 'stored', 'r', 't', 't', id]);

  it('gives a card the members it is drawn for and the relationships inside it, and a merged line the relationships it stands for, from the stand-ins of the scene', () => {
    const { renderer } = mounted();
    const standIns = new Map([
      [node('m1'), 'group:g1'],
      [node('m2'), 'group:g1'],
      [edge('inside'), 'group:g1'],
      [edge('x1'), 'ab'],
      [edge('x2'), 'ab'],
      ['remainder-of-m1', 'group:g1'],
    ]);
    renderer.draw({ ...groupedScene(), standIns });
    const { cards, edges } = renderer.inspect();
    expect(cards).toEqual([expect.objectContaining({ id: 'group:g1', members: [node('m1'), node('m2')], inside: [edge('inside')] })]);
    expect(edges.find((line) => line.id === 'ab')?.standsFor).toEqual([edge('x1'), edge('x2')]);
  });

  it('gives a line drawn for itself and a card of a scene without stand-ins nothing they stand for', () => {
    const { renderer } = mounted();
    renderer.draw(groupedScene());
    const { cards, edges } = renderer.inspect();
    expect(cards[0]).toMatchObject({ members: [], inside: [] });
    expect(edges.every((line) => line.standsFor?.length === 0)).toBe(true);
  });
});
