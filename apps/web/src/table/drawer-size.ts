/** The drawer's height as its frames draw it, and the least it is given: its tabs, headings and three rows. */
export const DRAWER_HEIGHT = 332;
export const DRAWER_LEAST = 173;
/** The room kept between the tool strip and the bottom toggles, the toggles' height, and the room between the toggles and the drawer. */
const UNDER_STRIP = 16 + 36 + 16;

/** The height of the drawer in a column `column` high whose tool strip ends `stripBottom` below its top: less than its own height only where the tool strip and the toggles would otherwise collide. */
export function drawerHeight(column: number | undefined, stripBottom: number | undefined): number {
  if (column === undefined || stripBottom === undefined) return DRAWER_HEIGHT;
  return Math.min(DRAWER_HEIGHT, Math.max(DRAWER_LEAST, column - (stripBottom + UNDER_STRIP)));
}
