// Where the page's panels sit (web/src/panels/layout.ts): placing, snapping, resizing, remembering.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anchor, defaultRect, EDGE, formatLayout, GAP, KEEP_VISIBLE, PANELS, parseLayout, placeRect, resizeRect, snapMove, STEP, type Rect } from '../web/src/panels/layout.ts';

const vp = { w: 1600, h: 850 };
const min = { w: 200, h: 100 };

test('the first layout fits the window, with nothing overlapping', () => {
  for (const size of [vp, { w: 1000, h: 600 }, { w: 2560, h: 1300 }]) {
    const rects = PANELS.map((id) => defaultRect(id, size));
    for (const [i, a] of rects.entries()) {
      assert.ok(a.x >= EDGE && a.y >= EDGE && a.x + a.w <= size.w - EDGE && a.y + a.h <= size.h - EDGE, `${PANELS[i]} is inside`);
      for (const b of rects.slice(i + 1)) {
        assert.ok(a.x + a.w + GAP <= b.x || a.y + a.h + GAP <= b.y, `${PANELS[i]} has a gap before the next`);
      }
    }
  }
});

test('a moved panel is stored against its nearest sides and comes back to the same place', () => {
  const places: Rect[] = [
    { x: 12, y: 12, w: 300, h: 300 },
    { x: 1288, y: 12, w: 300, h: 300 },
    { x: 12, y: 638, w: 400, h: 200 },
    { x: 640, y: 600, w: 320, h: 200 },
  ];
  for (const r of places) assert.deepEqual(placeRect(anchor(r, vp), vp, min), r);
});

test('it keeps its corner when the window changes size, and stays in reach when it shrinks', () => {
  const right = anchor({ x: 1288, y: 12, w: 300, h: 300 }, vp);
  assert.equal(placeRect(right, { w: 1000, h: 700 }, min).x, 1000 - 12 - 300);
  const small = { w: 950, h: 400 };
  const lost = placeRect({ ax: 'l', ay: 't', dx: 3000, dy: 2000, w: 300, h: 300 }, small, min);
  assert.equal(lost.x, small.w - KEEP_VISIBLE);
  assert.equal(lost.y, small.h - KEEP_VISIBLE);
  assert.equal(placeRect({ ax: 'l', ay: 't', dx: 0, dy: -500, w: 300, h: 300 }, vp, min).y, 0, 'its title bar never goes under the top bar');
});

test('moving snaps to the window and to other panels, and one key press always gets away', () => {
  const other = { x: 12, y: 12, w: 300, h: 300 };
  assert.equal(snapMove({ x: 17, y: 500, w: 200, h: 100 }, [], vp).x, EDGE);
  assert.equal(snapMove({ x: 12 + 300 + 13, y: 200, w: 200, h: 100 }, [other], vp).x, 12 + 300 + GAP);
  assert.deepEqual(snapMove({ x: 500, y: 500, w: 200, h: 100 }, [other], vp), { x: 500, y: 500, w: 200, h: 100 });
  let x = EDGE;
  for (let i = 0; i < 40; i++) {
    const next = snapMove({ x: x + STEP, y: 500, w: 200, h: 100 }, [other], vp).x;
    assert.ok(next > x, `moves on from ${x}`);
    x = next;
  }
});

test('resizing moves only the held edge and keeps a minimum size', () => {
  const start = { x: 400, y: 300, w: 300, h: 200 };
  assert.deepEqual(resizeRect(start, 'se', 50, 40, min, [], vp), { x: 400, y: 300, w: 350, h: 240 });
  assert.deepEqual(resizeRect(start, 'w', -50, 90, min, [], vp), { x: 350, y: 300, w: 350, h: 200 });
  assert.deepEqual(resizeRect(start, 'n', 0, 500, min, [], vp), { x: 400, y: 400, w: 300, h: 100 });
  assert.equal(resizeRect(start, 'e', 5000, 0, min, [], vp).w, vp.w - 400);
});

test('the layout is remembered, and anything unreadable gives the first one', () => {
  const place = anchor({ x: 700, y: 100, w: 400, h: 300 }, vp);
  const saved = { locked: true, panels: { rooms: { hidden: true, folded: false }, people: { place, hidden: false, folded: true } } };
  assert.deepEqual(parseLayout(formatLayout(saved)), saved);
  for (const bad of [null, '', 'not json', '[]', '{"v":99,"panels":{"rooms":{"hidden":true}}}']) {
    assert.deepEqual(parseLayout(bad), { locked: false, panels: {} });
  }
  const odd = parseLayout('{"v":1,"panels":{"main":{"hidden":true},"rooms":{"place":{"ax":"x"}},"other":{}}}');
  assert.deepEqual(odd.panels, { main: { hidden: false, folded: false }, rooms: { hidden: false, folded: false } }, 'the dialogue can’t be hidden');
});
