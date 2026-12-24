import { fmtWhen, sessionState } from '../format.ts';
import type { AppState, Boot, RoomSnapshot } from '../types.ts';
import { AppLimit } from './AppLimit.tsx';
import { ChangesSwitch } from './ChangesSwitch.tsx';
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

/** The open room's options. */
export function RoomOptions({ room, boot, apps, announce, onUpdate }: Props) {
  const hasAgents = room.participants.some((p) => p.agent);
  const hasApps = room.participants.some((p) => p.via === 'app');
  const listening = room.participants.filter((p) => p.via === 'app' && !p.removed && sessionState(apps, p) === 'listening').length;

  return (
    <div className="controls">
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
    </div>
  );
}
