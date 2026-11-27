/** A name keeps at least this much before the controls of its bar take a line of their own. */
export const LEAST_NAME = 120;

/** One text of a bar: the width of the words around the name, and of the name in full. */
export interface BarText {
  readonly fixed: number;
  readonly name: number;
}

export interface BarLayout {
  readonly lines: 1 | 2;
  /** The room each text's name has, in the order given. */
  readonly names: readonly number[];
}

/**
 * How a bar of names shares its width. `room` is what a line has for its content; `sentence` stands first, then the `ways`, each a control with a name, then the `controls` with none, `gap` apart.
 * One line while each name gets the least width or fits whole; otherwise what follows the sentence stands on a second line and each name has its own line's room.
 */
export function barLayout(room: number, sentence: BarText, ways: readonly BarText[], controls: readonly number[], gap: number): BarLayout {
  const texts = [sentence, ...ways];
  const wide = controls.reduce((sum, width) => sum + width, 0);
  const fixed = texts.reduce((sum, text) => sum + text.fixed, wide + gap * (texts.length + controls.length - 1));
  const least = texts.reduce((sum, text) => sum + Math.min(text.name, LEAST_NAME), 0);
  if (fixed + least > room) {
    const beside = wide + gap * (ways.length + controls.length - 1);
    return { lines: 2, names: [sentence, ...ways.map((way) => ({ fixed: way.fixed + beside, name: way.name }))].map((text) => Math.max(0, Math.min(text.name, room - text.fixed))) };
  }
  // the shorter names are given what they need first, and the others share what is left
  const names = texts.map(() => 0);
  let left = room - fixed;
  const order = texts.map((text, at) => ({ at, name: text.name })).sort((a, b) => a.name - b.name);
  order.forEach(({ at, name }, done) => {
    const share = Math.min(name, Math.floor(left / (order.length - done)));
    names[at] = share;
    left -= share;
  });
  return { lines: 1, names };
}
