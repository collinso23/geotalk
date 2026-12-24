// The page's panels: each is a frame with a title bar to drag it by, grips to
// resize it, and buttons to fold or hide it. The look and the behaviour follow
// geometrica-game-01's panels. Everything also works from the keyboard.

import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { anchor, defaultRect, EDGES, FLOAT_WIDTH, formatLayout, HEAD, MIN, PANELS, parseLayout, placeRect, resizeRect, snapMove, STEP, type Edge, type Layout, type PanelId, type PanelState, type Rect, type Size } from './layout.ts';

const KEY = 'geotalk.layout';
/** The top bar's height; the panels have the rest of the window. Also in style.css. */
const BAR = 52;
const NAMES: Record<PanelId, string> = { rooms: 'Rooms', people: 'Participants', options: 'Room options', main: 'Dialogue' };
const MENU_BUTTON = 'panels-button';
const START_ORDER: PanelId[] = ['main', 'rooms', 'people', 'options'];

interface Desk {
  layout: Layout;
  /** False in a narrow window: the panels stack in one column. */
  floating: boolean;
  vp: Size;
  /** Back to front. The dialogue stays at the back, so a panel laid over it isn't lost. */
  order: PanelId[];
  /** The panel's full size and place, folded or not. */
  rectOf: (id: PanelId) => Rect;
  /** The other panels in view, as they look now: what a moved panel snaps to. */
  others: (id: PanelId) => Rect[];
  change: (id: PanelId, next: PanelState) => void;
  front: (id: PanelId) => void;
  lock: (locked: boolean) => void;
  reset: () => void;
  say: (text: string) => void;
}

const DeskContext = createContext<Desk | null>(null);
function useDesk(): Desk {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error('A panel needs a PanelsProvider around it.');
  return desk;
}

function savedLayout(): Layout {
  try {
    return parseLayout(localStorage.getItem(KEY));
  } catch {
    return parseLayout(null);
  }
}

const viewport = (): Size => ({ w: window.innerWidth, h: window.innerHeight - BAR });

/** Holds the layout, and remembers it in this browser. */
export function PanelsProvider({ children }: { children: ReactNode }) {
  const [layout, setLayout] = useState(savedLayout);
  const [order, setOrder] = useState(START_ORDER);
  const [vp, setVp] = useState(viewport);
  const [said, setSaid] = useState('');

  useEffect(() => {
    const onResize = () => setVp(viewport());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(KEY, formatLayout(layout));
    } catch {
      /* not remembered; nothing else depends on it */
    }
  }, [layout]);

  const desk = useMemo<Desk>(() => {
    const rectOf = (id: PanelId) => {
      const place = layout.panels[id]?.place;
      return place ? placeRect(place, vp, MIN[id]) : defaultRect(id, vp);
    };
    return {
      layout,
      order,
      vp,
      floating: vp.w > FLOAT_WIDTH,
      rectOf,
      others: (id) =>
        PANELS.filter((o) => o !== id && !layout.panels[o]?.hidden).map((o) => ({ ...rectOf(o), ...(layout.panels[o]?.folded ? { h: HEAD } : {}) })),
      change: (id, next) => setLayout((l) => ({ ...l, panels: { ...l.panels, [id]: { ...l.panels[id], ...next } } })),
      front: (id) => setOrder((o) => (id === 'main' || o.at(-1) === id ? o : [...o.filter((x) => x !== id), id])),
      lock: (locked) => setLayout((l) => ({ ...l, locked })),
      reset: () => {
        setLayout({ locked: false, panels: {} });
        setOrder(START_ORDER);
      },
      say: setSaid,
    };
  }, [layout, order, vp]);

  return (
    <DeskContext value={desk}>
      {children}
      <div className="sr-only" aria-live="polite">
        {said}
      </div>
    </DeskContext>
  );
}

/** The area the panels sit in. */
export function PanelArea({ children }: { children: ReactNode }) {
  return <div className={useDesk().floating ? 'desk floating' : 'desk stacked'}>{children}</div>;
}

interface PanelProps {
  id: PanelId;
  title: ReactNode;
  /** A new key starts the contents afresh, scrolled to the top. */
  contentKey?: string;
  /** The scrolling part, for a view that moves focus there. Only the dialogue's. */
  bodyRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

export function Panel({ id, title, contentKey, bodyRef, children }: PanelProps) {
  const { layout, floating, vp, order, rectOf, others, change, front, say } = useDesk();
  const { folded = false, hidden = false } = layout.panels[id] ?? {};
  /** Where it is during a drag; saved when the drag ends. Kept here, so only the frame is redrawn. */
  const [dragged, setDragged] = useState<Rect | null>(null);
  const movable = floating && !layout.locked;
  const rect = dragged ?? rectOf(id);
  const main = id === 'main';
  const Tag = main ? 'main' : 'section';
  const name = NAMES[id];

  const fold = () => change(id, { folded: !folded });

  const moved = (start: Rect, dx: number, dy: number): Rect => {
    const h = folded ? HEAD : start.h;
    return { ...snapMove({ ...start, x: start.x + dx, y: start.y + dy, h }, others(id), vp), h: start.h };
  };

  /** Follow one pointer until it is released, whatever it passes over. */
  function drag(e: PointerEvent<HTMLElement>, next: (dx: number, dy: number) => Rect) {
    if (e.button !== 0 || !movable) return;
    e.stopPropagation();
    front(id);
    const el = e.currentTarget;
    const { pointerId, clientX, clientY } = e;
    let last: Rect | null = null;
    el.setPointerCapture(pointerId);
    const onMove = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      const dx = ev.clientX - clientX;
      const dy = ev.clientY - clientY;
      if (!last && Math.hypot(dx, dy) < 3) return;
      last = next(dx, dy);
      setDragged(last);
    };
    const onEnd = (ev: globalThis.PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onEnd);
      el.removeEventListener('pointercancel', onEnd);
      if (last) change(id, { place: anchor(last, vp) });
      setDragged(null);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onEnd);
    el.addEventListener('pointercancel', onEnd);
  }

  function onHead(e: PointerEvent<HTMLElement>) {
    const button = (e.target as HTMLElement).closest('button');
    if (button && !button.classList.contains('frame-move')) return;
    const start = rectOf(id);
    drag(e, (dx, dy) => moved(start, dx, dy));
  }

  function onGrip(edge: Edge, e: PointerEvent<HTMLElement>) {
    const start = rectOf(id);
    drag(e, (dx, dy) => resizeRect(start, edge, dx, dy, MIN[id], others(id), vp));
  }

  /** Arrow keys on the ⋮⋮ button: move, or with Shift resize from the bottom right. */
  function onArrow(e: KeyboardEvent) {
    const by = { ArrowLeft: [-STEP, 0], ArrowRight: [STEP, 0], ArrowUp: [0, -STEP], ArrowDown: [0, STEP] }[e.key];
    if (!by || !movable || (e.shiftKey && folded)) return;
    e.preventDefault();
    const start = rectOf(id);
    const next = e.shiftKey ? resizeRect(start, 'se', by[0], by[1], MIN[id], others(id), vp) : moved(start, by[0], by[1]);
    change(id, { place: anchor(next, vp) });
    say(e.shiftKey ? `${Math.round(next.w)} wide, ${Math.round(next.h)} high` : `${Math.round(next.x)} from the left, ${Math.round(next.y)} from the top`);
  }

  function hide() {
    change(id, { hidden: true });
    say(`${name} hidden. The Panels menu brings it back.`);
    document.getElementById(MENU_BUTTON)?.focus();
  }

  return (
    <Tag
      id={main ? 'main' : undefined}
      tabIndex={main ? -1 : undefined}
      className={`frame frame-${id}${folded ? ' folded' : ''}`}
      hidden={hidden}
      aria-labelledby={main ? undefined : `${id}-h`}
      style={floating ? { left: rect.x, top: rect.y, width: rect.w, height: folded ? HEAD : rect.h, zIndex: order.indexOf(id) + 1 } : undefined}
      onPointerDownCapture={() => front(id)}
      onFocusCapture={() => front(id)}
    >
      <div
        className={`frame-head${movable ? ' movable' : ''}`}
        onPointerDown={onHead}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('button')) fold();
        }}
      >
        <h2 id={`${id}-h`} className="frame-title">
          {title}
        </h2>
        <span className="frame-buttons">
          {movable && (
            <button
              type="button"
              className="frame-move"
              aria-label={`Move or resize ${name}: arrow keys move it, Shift and arrow keys resize it`}
              title="Drag to move · or arrow keys, and Shift + arrow keys to resize"
              onKeyDown={onArrow}
            >
              ⋮⋮
            </button>
          )}
          <button type="button" aria-label={`${name} contents`} aria-expanded={!folded} title={folded ? 'Unfold' : 'Fold · or double-click the title bar'} onClick={fold}>
            {folded ? '▸' : '▾'}
          </button>
          {!main && (
            <button type="button" aria-label={`Hide ${name}`} title="Hide · bring it back from the Panels menu" onClick={hide}>
              ×
            </button>
          )}
        </span>
      </div>
      <div key={contentKey} className="frame-body" hidden={folded} ref={bodyRef} {...(main ? { role: 'region', 'aria-labelledby': 'main-h', tabIndex: 0 } : {})}>
        {children}
      </div>
      {movable && !folded && EDGES.map((edge) => <div key={edge} className={`grip ${edge}`} aria-hidden="true" onPointerDown={(e) => onGrip(edge, e)} />)}
    </Tag>
  );
}

/** The top bar's Panels button: show or hide panels, lock the layout, or put it all back. */
export function PanelsMenu() {
  const { layout, floating, change, front, lock, reset, say } = useDesk();
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const outside = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  return (
    <div
      className="menu"
      ref={wrap}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button type="button" id={MENU_BUTTON} ref={button} aria-expanded={open} title="Show or hide panels · lock or reset the layout" onClick={() => setOpen(!open)}>
        Panels
      </button>
      {open && (
        <div className="popover" role="group" aria-label="Panels">
          {PANELS.filter((id) => id !== 'main').map((id) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={!layout.panels[id]?.hidden}
                onChange={(e) => {
                  change(id, { hidden: !e.target.checked });
                  if (e.target.checked) front(id);
                }}
              />
              {NAMES[id]}
            </label>
          ))}
          {floating && (
            <label className="lock">
              <input type="checkbox" checked={layout.locked} onChange={(e) => lock(e.target.checked)} />
              Lock layout
            </label>
          )}
          <button
            type="button"
            onClick={() => {
              reset();
              setOpen(false);
              button.current?.focus();
              say('Every panel is back where it started.');
            }}
          >
            Reset layout
          </button>
        </div>
      )}
    </div>
  );
}
