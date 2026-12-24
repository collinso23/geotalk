// Where the page's panels sit: moving, resizing, snapping and remembering.
// Adapted from the panel layout of geometrica-game-01 (src/client/ui/framework/layout.ts).
// Lengths are pixels, measured from the top left of the area below the top bar.
// A moved panel is stored against the sides of the window it is nearest, so it
// stays put when the window changes size. No DOM here: the tests run it in Node.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Size {
  w: number;
  h: number;
}

/** Where you put a panel. */
export interface Place {
  /** The side the horizontal distance is measured from: left, centre or right. */
  ax: 'l' | 'c' | 'r';
  ay: 't' | 'b';
  /** From that side to the panel's edge (for 'c', from the centre line to the panel's centre). */
  dx: number;
  dy: number;
  w: number;
  h: number;
}

export type PanelId = 'rooms' | 'people' | 'options' | 'main';
export const PANELS: PanelId[] = ['rooms', 'people', 'options', 'main'];

/** What you changed about a panel. One you never moved has no place, and follows the default. */
export interface PanelState {
  place?: Place;
  hidden?: boolean;
  folded?: boolean;
}
export interface Layout {
  locked: boolean;
  panels: Partial<Record<PanelId, PanelState>>;
}

/** Kept from the window's edges, and between panels. */
export const EDGE = 12;
export const GAP = 8;
/** Closer than this to an edge, a dragged panel snaps to it. */
export const SNAP = 8;
/** One press of an arrow key. More than SNAP, so a snapped panel can always leave. */
export const STEP = 16;
/** However a panel is moved or the window shrinks, this much of it stays in reach. */
export const KEEP_VISIBLE = 48;
/** A folded panel's height: its title bar. */
export const HEAD = 36;
/** Below this width the panels stack in one column and don't float. */
export const FLOAT_WIDTH = 900;

export const MIN: Record<PanelId, Size> = {
  rooms: { w: 220, h: 100 },
  people: { w: 240, h: 100 },
  options: { w: 260, h: 100 },
  main: { w: 340, h: 200 },
};

/** The first layout, and the one after a reset: three panels down the left, the dialogue beside them. */
export function defaultRect(id: PanelId, vp: Size): Rect {
  const w = clamp(Math.round(vp.w * 0.28), 300, 360);
  const room = vp.h - 2 * EDGE - 2 * GAP;
  const rooms = Math.max(MIN.rooms.h, Math.round(room * 0.27));
  const people = Math.max(MIN.people.h, Math.round(room * 0.3));
  switch (id) {
    case 'rooms':
      return { x: EDGE, y: EDGE, w, h: rooms };
    case 'people':
      return { x: EDGE, y: EDGE + rooms + GAP, w, h: people };
    case 'options':
      return { x: EDGE, y: EDGE + rooms + people + 2 * GAP, w, h: Math.max(MIN.options.h, room - rooms - people) };
    case 'main': {
      const x = EDGE + w + GAP;
      return { x, y: EDGE, w: clamp(vp.w - x - EDGE, MIN.main.w, 920), h: Math.max(MIN.main.h, vp.h - 2 * EDGE) };
    }
  }
}

/** Store a rect against the sides it is nearest. */
export function anchor(r: Rect, vp: Size): Place {
  const cx = r.x + r.w / 2;
  const ax = cx < vp.w / 3 ? 'l' : cx > (vp.w * 2) / 3 ? 'r' : 'c';
  const ay = r.y + r.h / 2 < vp.h / 2 ? 't' : 'b';
  const dx = ax === 'l' ? r.x : ax === 'r' ? vp.w - r.x - r.w : cx - vp.w / 2;
  const dy = ay === 't' ? r.y : vp.h - r.y - r.h;
  return { ax, ay, dx: Math.round(dx), dy: Math.round(dy), w: Math.round(r.w), h: Math.round(r.h) };
}

/** Where a stored place falls in this window. Kept in reach; the stored place itself isn't changed. */
export function placeRect(p: Place, vp: Size, min: Size): Rect {
  const w = clamp(p.w, Math.min(min.w, vp.w - 2 * EDGE), vp.w - 2 * EDGE);
  const x = p.ax === 'l' ? p.dx : p.ax === 'r' ? vp.w - p.dx - w : vp.w / 2 + p.dx - w / 2;
  const y = clamp(p.ay === 't' ? p.dy : vp.h - p.dy - p.h, 0, vp.h - KEEP_VISIBLE);
  return { x: clamp(x, KEEP_VISIBLE - w, vp.w - KEEP_VISIBLE), y, w, h: clamp(p.h, min.h, vp.h - y) };
}

/** Snap a moved rect to the window's margins and to other panels' edges. */
export function snapMove(r: Rect, others: Rect[], vp: Size): Rect {
  const xs = [EDGE, vp.w - EDGE - r.w];
  const ys = [EDGE, vp.h - EDGE - r.h];
  for (const o of others) {
    xs.push(o.x + o.w + GAP, o.x - GAP - r.w, o.x, o.x + o.w - r.w);
    ys.push(o.y + o.h + GAP, o.y - GAP - r.h, o.y, o.y + o.h - r.h);
  }
  return {
    ...r,
    x: clamp(nearest(r.x, xs), KEEP_VISIBLE - r.w, vp.w - KEEP_VISIBLE),
    y: clamp(nearest(r.y, ys), 0, vp.h - KEEP_VISIBLE),
  };
}

export type Edge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const EDGES: Edge[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'];

/** Resize from an edge or corner, keeping a minimum size and snapping the moved edges. */
export function resizeRect(start: Rect, edge: Edge, dx: number, dy: number, min: Size, others: Rect[], vp: Size): Rect {
  let left = start.x;
  let right = start.x + start.w;
  let top = start.y;
  let bottom = start.y + start.h;
  const xs = [EDGE, vp.w - EDGE, ...others.flatMap((o) => [o.x - GAP, o.x + o.w + GAP, o.x, o.x + o.w])];
  const ys = [EDGE, vp.h - EDGE, ...others.flatMap((o) => [o.y - GAP, o.y + o.h + GAP, o.y, o.y + o.h])];
  if (edge.includes('e')) right = clamp(nearest(right + dx, xs), left + min.w, vp.w);
  if (edge.includes('w')) left = clamp(nearest(left + dx, xs), 0, right - min.w);
  if (edge.includes('s')) bottom = clamp(nearest(bottom + dy, ys), top + min.h, vp.h);
  if (edge.includes('n')) top = clamp(nearest(top + dy, ys), 0, bottom - min.h);
  return { x: left, y: top, w: right - left, h: bottom - top };
}

function nearest(v: number, candidates: number[]): number {
  let best = v;
  let gap = SNAP;
  for (const c of candidates) {
    const d = Math.abs(c - v);
    if (d <= gap) {
      gap = d;
      best = c;
    }
  }
  return best;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), Math.max(lo, hi));
}

const FORMAT = 1;

/** Reads a saved layout. Anything that isn't one gives the default layout. */
export function parseLayout(text: string | null): Layout {
  const layout: Layout = { locked: false, panels: {} };
  try {
    const saved = JSON.parse(text ?? 'null') as { v?: number; locked?: unknown; panels?: Record<string, PanelState> } | null;
    if (saved?.v !== FORMAT) return layout;
    layout.locked = saved.locked === true;
    for (const id of PANELS) {
      const p = saved.panels?.[id];
      if (!p) continue;
      layout.panels[id] = { hidden: p.hidden === true && id !== 'main', folded: p.folded === true, ...(isPlace(p.place) ? { place: p.place } : {}) };
    }
  } catch {
    /* not a layout: start from the default */
  }
  return layout;
}

function isPlace(p: Place | undefined): p is Place {
  return !!p && ['l', 'c', 'r'].includes(p.ax) && ['t', 'b'].includes(p.ay) && [p.dx, p.dy, p.w, p.h].every(Number.isFinite);
}

export function formatLayout(layout: Layout): string {
  return JSON.stringify({ v: FORMAT, ...layout });
}
