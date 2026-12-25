import { Fragment, useEffect, useLayoutEffect, useRef } from 'react';
import type { Drafts } from '../drafts.ts';
import { labelOf } from '../format.ts';
import { linkTo, newDay } from '../links.ts';
import { YOU, type AppState, type Entry, type RoomSnapshot } from '../types.ts';
import { BlockedNote } from './BlockedNote.tsx';
import { DayLine, EntryItem } from './EntryItem.tsx';
import { LiveTurn } from './LiveTurn.tsx';
import { PostBox } from './PostBox.tsx';

interface Props {
  room: RoomSnapshot;
  apps: AppState[];
  drafts: Drafts;
  /** The message you followed a link to. A new object each time, so following it again goes there again. */
  goTo: { message: number } | null;
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

/** What scrolls the dialogue: its panel, or the whole page when the panels are stacked. */
function scrollerOf(root: HTMLElement | null): HTMLElement {
  const body = root?.closest<HTMLElement>('.frame-body');
  return body && getComputedStyle(body).overflowY !== 'visible' ? body : (document.scrollingElement as HTMLElement);
}

/** What a screen reader hears when an entry arrives. Private ones are named, not read out: they are folded on the page too. */
function heard(room: RoomSnapshot, e: Entry): string {
  const who = labelOf(room, e.author);
  if (e.visibility === 'private') {
    if (e.input === undefined) return `Private note by ${who}.`;
    return e.cut === undefined ? `${who}’s turn ${e.turn} ended.` : `${who}’s turn ${e.turn} was cut off. ${e.cut}`;
  }
  return `New message from ${who}${e.to?.includes(YOU) ? ' for you' : ''}: ${e.text.slice(0, 300)}`;
}
/** Which turn is in progress, if any. A second try of the same turn counts as another one. */
const turnOf = ({ active: a }: RoomSnapshot) => (a ? `${a.participant} ${a.turn} ${a.startedAt}` : '');

/** The open room's dialogue. Its participants and options have panels of their own. */
export function RoomView({ room, apps, drafts, goTo, announce, onUpdate }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const hasAgents = room.participants.some((p) => p.agent);
  const hasApps = room.participants.some((p) => p.via === 'app');

  // New entries (not your own), turns that start, and status changes are read out as they arrive.
  const seen = useRef({ id: room.id, count: room.entries.length, turn: turnOf(room), status: room.status, postsLeft: room.appPostsLeft });
  useEffect(() => {
    const prev = seen.current;
    if (prev.id === room.id) {
      const parts = room.entries.slice(prev.count).filter((e) => e.author !== YOU).map((e) => heard(room, e));
      if (room.active && prev.turn !== turnOf(room)) parts.push(`${labelOf(room, room.active.participant)} is writing turn ${room.active.turn}.`);
      if (hasAgents && prev.status !== room.status) parts.push(`Room ${room.status}.`);
      if (hasApps && prev.postsLeft > 0 && room.appPostsLeft === 0) parts.push('App posts used up.');
      if (parts.length > 0) announce(parts.join(' '));
    }
    seen.current = { id: room.id, count: room.entries.length, turn: turnOf(room), status: room.status, postsLeft: room.appPostsLeft };
  }, [room, hasAgents, hasApps, announce]);

  // A room opens at its newest message, which stays in view while you're at the bottom.
  const stick = useRef(true);
  const shown = useRef(room.id);
  useEffect(() => {
    const body = root.current?.closest<HTMLElement>('.frame-body');
    if (!body) return;
    const onScroll = () => {
      if (body.clientHeight === 0) return; // folded
      const d = scrollerOf(body);
      stick.current = d.scrollHeight - d.scrollTop - d.clientHeight < 160;
    };
    // Resizing the panel or the window keeps the newest message in view too.
    const resized = new ResizeObserver(() => {
      const d = scrollerOf(body);
      if (stick.current) d.scrollTop = d.scrollHeight;
    });
    resized.observe(body);
    body.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      resized.disconnect();
      body.removeEventListener('scroll', onScroll);
      window.removeEventListener('scroll', onScroll);
    };
  }, []);
  useLayoutEffect(() => {
    const d = scrollerOf(root.current);
    if (shown.current !== room.id) stick.current = true;
    shown.current = room.id;
    if (stick.current) d.scrollTop = d.scrollHeight;
  }, [room.id, room.entries.length, room.active?.turn, room.active?.pieces]);

  // A link to a message goes there, once. After the effect above, which would go to the newest one.
  const went = useRef<Props['goTo']>(null);
  useLayoutEffect(() => {
    if (!goTo || went.current === goTo) return;
    const entry = document.getElementById(linkTo(room, goTo.message).slice(1));
    if (!entry) return;
    went.current = goTo;
    stick.current = false;
    entry.scrollIntoView({ block: 'center' });
    entry.focus({ preventScroll: true });
  }, [goTo, room]);

  return (
    <div className="room" ref={root}>
      <h3 className="sr-only">Messages</h3>
      {/* All of this starts afresh with another room. One key around it: neighbours with equal keys get mixed up. */}
      <Fragment key={room.id}>
        {room.entries.length === 0 && <p className="empty">No messages yet.</p>}
        <ol className="messages">
          {room.entries.map((e, i) => {
            const day = newDay(e.at, room.entries[i - 1]?.at);
            return (
              <Fragment key={e.seq}>
                {day && <DayLine at={day} />}
                <EntryItem entry={e} room={room} linked={goTo?.message === e.seq} drafts={drafts} announce={announce} />
              </Fragment>
            );
          })}
        </ol>
        {(room.active || (room.status === 'running' && !room.blocked)) && <LiveTurn room={room} onUpdate={onUpdate} />}
        <BlockedNote room={room} onUpdate={onUpdate} />
      </Fragment>
      <PostBox room={room} apps={apps} drafts={drafts} announce={announce} onUpdate={onUpdate} />
    </div>
  );
}
