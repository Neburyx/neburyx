export type UiIconName =
  | 'triangle-down'
  | 'triangle-up'
  | 'triangle-right'
  | 'dots'
  | 'close'
  | 'edit'
  | 'info'
  | 'bar'
  | 'close-large'
  | 'key-cmd'
  | 'key-shift'
  | 'key-option'
  | 'key-delete'
  | 'key-return';

/** One drawn part: a filled path, or a path or circle stroked at the given width, with butt ends and mitred corners unless round. */
export type UiIconPart =
  | { readonly d: string; readonly stroke?: number; readonly round?: true }
  | { readonly circle: { readonly cx: number; readonly cy: number; readonly r: number }; readonly stroke: number };

interface UiIconShape {
  readonly width: number;
  readonly height: number;
  readonly parts: readonly UiIconPart[];
}

/** The drawings of the icon sheet, each at the one size the screens use, on a whole-pixel grid, in the colour of the surrounding text. */
export const UI_ICON_SHAPES: Readonly<Record<UiIconName, UiIconShape>> = {
  'triangle-down': { width: 12, height: 12, parts: [{ d: 'M3 4L9 4L6 7L3 4Z' }] },
  'triangle-up': { width: 12, height: 12, parts: [{ d: 'M3 8L9 8L6 5L3 8Z' }] },
  'triangle-right': { width: 12, height: 12, parts: [{ d: 'M4 3L4 9L7 6L4 3Z' }] },
  dots: { width: 16, height: 16, parts: [{ d: 'M2 7L4 7L4 9L2 9L2 7ZM7 7L9 7L9 9L7 9L7 7ZM12 7L14 7L14 9L12 9L12 7Z' }] },
  close: { width: 16, height: 16, parts: [{ d: 'M4 4L12 12M12 4L4 12', stroke: 1.5 }] },
  edit: {
    width: 12,
    height: 12,
    parts: [
      { d: 'M1 11L2 7L8 1L11 4L5 10L1 11Z', stroke: 1 },
      { d: 'M6.5 2.5L9.5 5.5', stroke: 1 },
    ],
  },
  info: { width: 12, height: 12, parts: [{ circle: { cx: 6, cy: 6, r: 5.5 }, stroke: 1 }, { d: 'M5 5L7 5L7 9L5 9L5 5ZM5 3L7 3L7 4L5 4L5 3Z' }] },
  bar: { width: 12, height: 16, parts: [{ d: 'M6 1L7 1L7 15L6 15L6 1Z' }] },
  'close-large': { width: 18, height: 18, parts: [{ d: 'M13.5 4.5L4.5 13.5M4.5 4.5L13.5 13.5', stroke: 1.5, round: true }] },
  'key-cmd': { width: 12, height: 12, parts: [{ d: 'M4.5 4.5L4.5 2.5L2.5 2.5L2.5 4.5L4.5 4.5L7.5 4.5L7.5 2.5L9.5 2.5L9.5 4.5L7.5 4.5L7.5 7.5L9.5 7.5L9.5 9.5L7.5 9.5L7.5 7.5L4.5 7.5L4.5 9.5L2.5 9.5L2.5 7.5L4.5 7.5L4.5 4.5Z', stroke: 1, round: true }] },
  'key-shift': { width: 12, height: 12, parts: [{ d: 'M6 1.5L10.5 6.5L8.5 6.5L8.5 10.5L3.5 10.5L3.5 6.5L1.5 6.5Z', stroke: 1, round: true }] },
  'key-option': { width: 12, height: 12, parts: [{ d: 'M1.5 3.5L4.5 3.5L7.5 8.5L10.5 8.5M7.5 3.5L10.5 3.5', stroke: 1, round: true }] },
  'key-delete': { width: 12, height: 12, parts: [{ d: 'M4.5 2.5L10.5 2.5L10.5 9.5L4.5 9.5L1.5 6ZM6 4.5L9 7.5M9 4.5L6 7.5', stroke: 1, round: true }] },
  'key-return': { width: 12, height: 12, parts: [{ d: 'M9.5 2.5L9.5 7.5L2.5 7.5M4.5 5.5L2.5 7.5L4.5 9.5', stroke: 1, round: true }] },
};
