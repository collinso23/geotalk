import { useEffect, useRef } from 'react';
import { fmtWhen, sessionState } from '../format.ts';
import type { AppState, Boot, RoomSnapshot } from '../types.ts';
import { AppLimit } from './AppLimit.tsx';
import { ChangesSwitch } from './ChangesSwitch.tsx';
import { Participants } from './Participants.tsx';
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

/** The open room's participants and options, for the side panel. The dialogue itself is in RoomView. */
export function RoomSide({ room, boot, apps, announce, onUpdate }: Props) {
  const top = useRef<HTMLDivElement>(null);
  const hasAgents = room.participants.some((p) => p.agent);
  const hasApps = room.participants.some((p) => p.via === 'app');
  const listening = room.participants.filter((p) => p.via === 'app' && !p.removed && sessionState(apps, p) === 'listening').length;

  // A room picked far down the list: show its options, which are above the list.
  // In braces: scrollTo returns a promise in newer browsers, and React would call it as a cleanup.
  useEffect(() => {
    top.current?.closest('.side')?.scrollTo(0, 0);
  }, []);

  return (
    <div className="room-side" ref={top}>
      <Participants room={room} boot={boot} apps={apps} announce={announce} onUpdate={onUpdate} />
      <section className="panel controls" aria-labelledby="options-h">
        <h2 id="options-h">Room {room.number} options</h2>
        <RoomTitle room={room} announce={announce} onUpdate={onUpdate} />
        {hasAgents ? <TurnControls room={room} onUpdate={onUpdate} /> : <p className="reason">{room.statusReason}</p>}
        {hasApps && <AppLimit room={room} hasAgents={hasAgents} listening={listening} onUpdate={onUpdate} />}
        {hasApps && <ChangesSwitch room={room} announce={announce} onUpdate={onUpdate} />}
        <details className="extras">
          <summary>About this room</summary>
          <p className="hint">
            {room.settings.anonymous ? 'Anonymous: agents don’t see which app or model anyone is. ' : ''}Created {fmtWhen(room.createdAt)}
            {room.restored ? ', rebuilt from its log after a server restart' : ''}. Log: {boot.runsDir}\{room.id}.jsonl
          </p>
        </details>
      </section>
    </div>
  );
}
