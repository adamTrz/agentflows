// Sizes the canvas renders, and where a new block goes so it lands clear of the others.

export type Point = { x: number; y: number };
export type Rect = Point & { width: number; height: number };

/** `.node` in styles.css. */
export const NODE_WIDTH = 240;
/** `.node.start-node` in styles.css, and its rendered height with one line of inputs. */
export const START_NODE = { width: 130, height: 56 };
/** How far an exit dot (`.react-flow__handle.out`, right: -15px, 9px plus a 2px border) sticks out past the node's right edge. */
export const EXIT_DOT_OVERHANG = 20;
/**
 * A `.node` block's rendered height (styles.css), measured in the editor: 57px of border, padding, kind
 * chip and name, 17px for each text line under the name (the subtitle, and an agent's model line), and,
 * when it has exits, an 11px divider plus 22px for each exit. An End node is 74px; Human and Command with
 * two exits are 129px.
 */
export const blockHeight = ({ exits, lines = 1 }: { exits: number; lines?: number }) =>
  57 + lines * 17 + (exits > 0 ? 11 + exits * 22 : 0);
/** A new block before it is measured: the tallest kinds as they render (human and command, two exits). */
export const NEW_BLOCK = { width: NODE_WIDTH, height: blockHeight({ exits: 2 }) };

const GAP = 20;
const STEP = 20;
const MAX_RINGS = 60;

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width + GAP && b.x < a.x + a.width + GAP && a.y < b.y + b.height + GAP && b.y < a.y + a.height + GAP;

/**
 * The top-left corner nearest to `at` (the wanted top-left, in flow coordinates) where a block of `size`
 * overlaps none of `taken`, its exit dots included, and stays inside `visible` (the canvas on screen, in flow
 * coordinates) when that has room. Searches a 20px grid outwards ring by ring; when nothing is free within
 * 60 rings it returns `at`.
 */
export function freeSpot(at: Point, taken: Rect[], size: { width: number; height: number } = NEW_BLOCK, visible?: Rect): Point {
  const blocked = taken.map((r) => ({ ...r, width: r.width + EXIT_DOT_OVERHANG }));
  const inView = (p: Point) =>
    !visible ||
    visible.width < size.width + EXIT_DOT_OVERHANG ||
    visible.height < size.height ||
    (p.x >= visible.x && p.y >= visible.y && p.x + size.width + EXIT_DOT_OVERHANG <= visible.x + visible.width && p.y + size.height <= visible.y + visible.height);
  const fits = (p: Point) => inView(p) && !blocked.some((r) => overlaps({ ...p, width: size.width + EXIT_DOT_OVERHANG, height: size.height }, r));
  for (let ring = 0; ring <= MAX_RINGS; ring++) {
    const candidates: Point[] = [];
    for (let i = -ring; i <= ring; i++)
      for (let j = -ring; j <= ring; j++)
        if (Math.max(Math.abs(i), Math.abs(j)) === ring) candidates.push({ x: at.x + i * STEP, y: at.y + j * STEP });
    candidates.sort((a, b) => Math.hypot(a.x - at.x, a.y - at.y) - Math.hypot(b.x - at.x, b.y - at.y));
    const free = candidates.find(fits);
    if (free) return free;
  }
  return at;
}

/** The top-left that centres a new block in `canvas` (a screen rect), in screen coordinates. */
export const canvasCentre = (canvas: Rect, size: { width: number; height: number } = NEW_BLOCK, zoom = 1): Point => ({
  x: canvas.x + canvas.width / 2 - (size.width * zoom) / 2,
  y: canvas.y + canvas.height / 2 - (size.height * zoom) / 2,
});
