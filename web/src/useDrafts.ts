import { useReducer, useState } from 'react';
import { Drafts } from './drafts.ts';
import type { RoomSnapshot } from './types.ts';

/** Your drafts, for as long as the page is open. `onUpdate` must stay the same function. */
export function useDrafts(onUpdate: (room: RoomSnapshot) => void): Drafts {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const [drafts] = useState(() => new Drafts(redraw, onUpdate));
  return drafts;
}
