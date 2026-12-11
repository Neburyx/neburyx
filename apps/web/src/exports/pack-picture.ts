import { checkPng, keepAcceptedPngChunks, MAX_VIEW_IMAGE_BYTES } from '@neburyx/contracts';
import type { PictureCapture } from '../canvas/masked-picture.js';
import type { SnapshotBounds } from '../canvas/snapshot.js';
import { drawingBoundsFor } from './picture.js';
import type { MaskedRead } from './masked-read.js';

export interface PackPictureDeps {
  /** Whether the capture is masked. */
  readonly mask: boolean;
  /** Whether the canvas already shows masked values (the session's own mask is on); a masked capture is then drawn from the canvas as it is. */
  readonly canvasShowsMasked: boolean;
  /** The canvas as it is, drawn within the bounds. */
  readonly snapshot: (bounds: SnapshotBounds) => Promise<Blob>;
  /** What a masked capture is drawn with when the canvas does not show masked values: the view is drawn again from the masked read, never from the canvas. */
  readonly apart?: PictureCapture;
  /** The masked read of the view's items; used only with `apart`. */
  readonly readMasked: () => Promise<MaskedRead>;
}

/**
 * The picture of the view for a pack, as the bytes of a PNG the server accepts, or nothing when one could not be drawn: the pack then says so. It is the drawing alone, with no header band. A masked
 * capture is drawn from the masked read; when that read fails there is no picture, and the canvas is never drawn in its place. A chunk the browser's encoder added that the server does not accept is
 * left out, and a picture that still does not pass the server's own check is dropped here rather than refusing the capture.
 */
export async function pictureForPack(deps: PackPictureDeps): Promise<Uint8Array | undefined> {
  try {
    const bounds = drawingBoundsFor();
    let drawing: Blob;
    // a masked capture whose canvas shows unmasked values is drawn from the masked read or not at all, whatever the caller passed
    const fromRead = deps.mask && !deps.canvasShowsMasked;
    if (!fromRead) {
      drawing = await deps.snapshot(bounds);
    } else {
      if (deps.apart === undefined) return undefined;
      const read = await deps.readMasked();
      if (!read.ok) return undefined;
      drawing = await deps.apart.draw({ nodes: read.nodes, edges: read.edges }, bounds);
    }
    if (drawing.size > MAX_VIEW_IMAGE_BYTES) return undefined;
    const kept = keepAcceptedPngChunks(new Uint8Array(await drawing.arrayBuffer()));
    return kept !== undefined && checkPng(kept).ok ? kept : undefined;
  } catch {
    return undefined;
  }
}
