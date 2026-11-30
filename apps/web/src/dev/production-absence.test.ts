// @vitest-environment node
import { join } from 'node:path';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

interface Piece {
  readonly name: 'generator' | 'loader' | 'route' | 'open-entity' | 'open-link' | 'stand-ins' | 'frame-sample' | 'canvas-readout' | 'table-readout' | 'drawing-inspection';
  readonly module: string;
  /** What a build that holds the piece carries: the marker the piece names itself by, and the names of the hooks it gives the page. */
  readonly markers: readonly string[];
}

const PIECES: readonly Piece[] = [
  { name: 'generator', module: '/src/dev/fixture-graph', markers: ['neburyx-dev-fixture-generator'] },
  { name: 'loader', module: '/src/dev/fixture-loader', markers: ['neburyx-dev-fixture-loader'] },
  { name: 'route', module: '/src/dev/fixture-page', markers: ['neburyx-dev-fixture-route'] },
  { name: 'open-entity', module: '/src/dev/open-entity-page', markers: ['neburyx-dev-open-entity-route'] },
  { name: 'open-link', module: '/src/dev/open-link-page', markers: ['neburyx-dev-open-link-route'] },
  { name: 'stand-ins', module: '/src/dev/stand-ins', markers: ['neburyx-dev-stand-ins', 'lastStandInKey'] },
  { name: 'frame-sample', module: '/src/dev/frame-sample', markers: ['neburyx-dev-frame-sample'] },
  { name: 'canvas-readout', module: '/src/dev/canvas-readout', markers: ['neburyx-dev-canvas-readout', 'readDrawnPositions', 'inspectDrawing', 'neburyx-dev-mark', 'focusedElement'] },
  { name: 'table-readout', module: '/src/dev/table-readout', markers: ['neburyx-dev-table-readout', 'readTableSets', 'devTableReadout'] },
  { name: 'drawing-inspection', module: '/src/dev/drawing-inspection', markers: ['standsFor'] },
];

const ROOT = join(import.meta.dirname, '..', '..');

interface Built {
  readonly moduleIds: readonly string[];
  readonly text: string;
}

async function built(options: { readonly mode: string; readonly entry?: string }): Promise<Built> {
  const result = await build({
    root: ROOT,
    mode: options.mode,
    logLevel: 'silent',
    build: {
      write: false,
      minify: true,
      ...(options.entry === undefined ? {} : { lib: { entry: join(ROOT, options.entry), formats: ['es'], fileName: 'control' } }),
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]).flatMap((item) => ('output' in item ? item.output : []));
  const moduleIds = outputs.flatMap((output) => (output.type === 'chunk' ? output.moduleIds : []));
  const text = outputs.map((output) => (output.type === 'chunk' ? output.code : typeof output.source === 'string' ? output.source : '')).join('\n');
  return { moduleIds, text };
}

function piecesIn(output: Built): string[] {
  return PIECES.filter((piece) => output.moduleIds.some((id) => id.includes(piece.module)) || piece.markers.some((marker) => output.text.includes(marker))).map((piece) => piece.name);
}

describe('a production build of the web app', () => {
  it('holds none of the fixture loader, the fixture generator, the fixture route, the open-entity page, the open-link page, the slot stand-ins, the frame sample, the canvas read-out, the table read-out and the drawing inspection of stand-ins: no module of theirs and no marker in any emitted file', async () => {
    const production = await built({ mode: 'production' });
    expect(production.moduleIds.length).toBeGreaterThan(0);
    expect(piecesIn(production)).toEqual([]);
  }, 120_000);

  it('does hold all ten in a development build, so the check has something to find', async () => {
    expect(piecesIn(await built({ mode: 'development' })).sort()).toEqual(['canvas-readout', 'frame-sample', 'generator', 'loader', 'open-entity', 'open-link', 'route', 'stand-ins', 'table-readout', 'drawing-inspection'].sort());
  }, 120_000);

  it.each([
    ['generator', 'src/dev/controls/generator.ts', ['generator']],
    ['loader', 'src/dev/controls/loader.ts', ['generator', 'loader']],
    ['route', 'src/dev/controls/route.ts', ['generator', 'loader', 'route', 'stand-ins']],
    ['open-entity', 'src/dev/controls/open-entity.ts', ['open-entity']],
    ['open-link', 'src/dev/controls/open-link.ts', ['open-link']],
    ['stand-ins', 'src/dev/controls/stand-ins.ts', ['stand-ins']],
    ['frame-sample', 'src/dev/controls/frame-sample.ts', ['frame-sample', 'loader', 'stand-ins']],
    ['canvas-readout', 'src/dev/controls/canvas-readout.ts', ['canvas-readout']],
    ['table-readout', 'src/dev/controls/table-readout.ts', ['table-readout']],
    ['drawing-inspection', 'src/dev/controls/drawing-inspection.ts', ['drawing-inspection']],
  ] as const)('is caught by the same check when a production-optimized build includes the %s (and what it imports)', async (_name, entry, expected) => {
    const control = await built({ mode: 'production', entry });
    expect(piecesIn(control).sort()).toEqual([...expected].sort());
  }, 120_000);
});
