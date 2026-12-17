import { useEffect, useState, type ReactNode } from 'react';
import { api, errorText } from '../api.ts';
import { labelOf } from '../format.ts';
import type { Boot, RoomSnapshot } from '../types.ts';

const HALTED = ['paused', 'finished', 'failed'];

/**
 * A button that stays focusable when it can't be used (aria-disabled instead of
 * disabled), so pressing Pause doesn't drop keyboard focus to the page.
 */
function Control({ enabled, onPress, className, children }: { enabled: boolean; onPress: () => void; className?: string; children: ReactNode }) {
  return (
    <button type="button" className={className} aria-disabled={!enabled} onClick={() => enabled && onPress()}>
      {children}
    </button>
  );
}

/** Pause, resume, stop and the turn limit, for rooms with agents geotalk runs. */
export function TurnControls({ room, boot, onUpdate }: { room: RoomSnapshot; boot: Boot; onUpdate: (room: RoomSnapshot) => void }) {
  const [limit, setLimit] = useState(room.settings.turnLimit);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!editing) setLimit(room.settings.turnLimit);
  }, [room.settings.turnLimit, editing]);

  async function act(action: string, body: object = {}) {
    try {
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}/${action}`, body));
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }

  const next = room.active
    ? `${labelOf(room, room.active.participant)} is replying`
    : room.status === 'stopped'
      ? ''
      : room.next
        ? `Next: ${room.next.label}`
        : 'Nothing new for any agent';

  return (
    <>
      <div className="status-line">
        <span className={`pill status-${room.status}`}>{room.status}</span>
        <span className="turns">
          Turns {room.turnsUsed} / {room.settings.turnLimit}
        </span>
        <span className="next">{next}</span>
      </div>
      <p className="reason">{room.statusReason}</p>
      <div className="buttons">
        <Control enabled={room.status === 'running'} onPress={() => act('pause')}>
          Pause
        </Control>
        <Control enabled={HALTED.includes(room.status) || room.status === 'pausing'} onPress={() => act('resume', { turnLimit: limit })}>
          {room.status === 'pausing' ? 'Cancel pause' : 'Resume'}
        </Control>
        <Control
          className="danger"
          enabled={room.status !== 'stopped'}
          onPress={() => {
            if (confirm('Stop this room? A reply in progress is cut off, and the room cannot be resumed.')) act('stop');
          }}
        >
          Stop
        </Control>
        <span className="limit">
          <label htmlFor="limit-input">Turn limit</label>
          <input
            id="limit-input"
            type="number"
            min={1}
            max={boot.limits.maxTurnLimit}
            step={1}
            value={limit}
            disabled={room.status === 'stopped'}
            onFocus={() => setEditing(true)}
            onBlur={() => setEditing(false)}
            onChange={(e) => setLimit(Number(e.target.value))}
          />
          <Control enabled={room.status !== 'stopped'} onPress={() => act('limit', { turnLimit: limit })}>
            Set
          </Control>
        </span>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
