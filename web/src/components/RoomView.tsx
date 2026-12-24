import { useEffect, useLayoutEffect, useRef } from 'react';
import { fmtWhen, labelOf, sessionState } from '../format.ts';
import type { AppState, Boot, RoomSnapshot } from '../types.ts';
import { AppLimit } from './AppLimit.tsx';
import { ChangesSwitch } from './ChangesSwitch.tsx';
import { EntryItem } from './EntryItem.tsx';
import { Participants } from './Participants.tsx';
import { PostBox } from './PostBox.tsx';
import { RoomTitle } from './RoomTitle.tsx';
import { TurnControls } from './TurnControls.tsx';

interface Props {
  room: RoomSnapshot;
  boot: Boot;
  /** The apps' sessions, kept up to date by the live updates. */
  apps: AppState[];
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

export function RoomView({ room, boot, apps, announce, onUpdate }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const hasAgents = room.participants.some((p) => p.agent);
  const hasApps = room.participants.some((p) => p.via === 'app');
  const listening = room.participants.filter((p) => p.via === 'app' && !p.removed && sessionState(apps, p) === 'listening').length;

  // Opening a room moves focus to its heading, so keyboard and screen reader users land in it.
  useEffect(() => heading.current?.focus({ preventScroll: true }), [room.id]);

  // New entries (not your own) and status changes are read out as they arrive.
  const seen = useRef({ id: room.id, count: room.entries.length, status: room.status, postsLeft: room.appPostsLeft });
  useEffect(() => {
    const prev = seen.current;
    if (prev.id === room.id) {
      const parts = room.entries
        .slice(prev.count)
        .filter((e) => e.author !== 'you')
        .map((e) => `New message from ${labelOf(room, e.author)}${e.to?.includes('you') ? ' for you' : ''}: ${e.text.slice(0, 300)}`);
      if (hasAgents && prev.status !== room.status) parts.push(`Room ${room.status}.`);
      if (hasApps && prev.postsLeft > 0 && room.appPostsLeft === 0) parts.push('App posts used up.');
      if (parts.length > 0) announce(parts.join(' '));
    }
    seen.current = { id: room.id, count: room.entries.length, status: room.status, postsLeft: room.appPostsLeft };
  }, [room, hasAgents, hasApps, announce]);

  // Keep the newest message in view while you're at the bottom.
  const stick = useRef(true);
  useEffect(() => {
    const onScroll = () => {
      const d = document.scrollingElement as HTMLElement;
      stick.current = d.scrollHeight - d.scrollTop - window.innerHeight < 160;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  useLayoutEffect(() => {
    if (stick.current) window.scrollTo(0, (document.scrollingElement as HTMLElement).scrollHeight);
  }, [room.id, room.entries.length, room.active?.turn]);

  return (
    <article className="room" aria-labelledby="room-h">
      <div className="controls">
        <RoomTitle key={`title ${room.id}`} room={room} heading={heading} announce={announce} onUpdate={onUpdate} />
        {hasAgents ? <TurnControls key={room.id} room={room} onUpdate={onUpdate} /> : <p className="reason">{room.statusReason}</p>}
        {hasApps && <AppLimit key={`apps ${room.id}`} room={room} hasAgents={hasAgents} listening={listening} onUpdate={onUpdate} />}
        {hasApps && <ChangesSwitch key={`changes ${room.id}`} room={room} announce={announce} onUpdate={onUpdate} />}
        <p className="hint">
          {room.settings.anonymous ? 'Anonymous: agents don’t see which app or model anyone is · ' : ''}Log: {boot.runsDir}\{room.id}.jsonl · created {fmtWhen(room.createdAt)}
          {room.restored ? ' · rebuilt from its log after a server restart' : ''}
        </p>
      </div>

      <Participants room={room} boot={boot} apps={apps} announce={announce} onUpdate={onUpdate} />

      <h3 className="sr-only">Messages</h3>
      {room.entries.length === 0 && <p className="empty">No messages yet.</p>}
      <ol className="messages">
        {room.entries.map((e) => (
          <EntryItem key={e.seq} entry={e} room={room} />
        ))}
      </ol>

      {room.active && (
        <div className="typing">
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span>
            {labelOf(room, room.active.participant)} is writing turn {room.active.turn}…
          </span>
          <details>
            <summary>Text being sent</summary>
            <pre>{room.active.input}</pre>
          </details>
        </div>
      )}

      <PostBox room={room} onUpdate={onUpdate} />
    </article>
  );
}
