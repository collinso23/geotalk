import { useState, type ReactNode } from 'react';
import { api, errorText } from '../api.ts';
import { labelOf } from '../format.ts';
import type { RoomSnapshot } from '../types.ts';

const HALTED = ['paused', 'finished', 'failed'];

/** The "More turns" number is remembered between rooms and visits. */
const MORE_KEY = 'geotalk.moreTurns';
function savedMore(): string {
  try {
    return localStorage.getItem(MORE_KEY) ?? '2';
  } catch {
    return '2';
  }
}

/**
 * A button that stays focusable when it can't be used (aria-disabled instead of
 * disabled), so pressing Pause doesn't drop keyboard focus to the page.
 */
function Control({ enabled, onPress, className, label, children }: { enabled: boolean; onPress: () => void; className?: string; label?: string; children: ReactNode }) {
  return (
    <button type="button" className={className} aria-label={label} aria-disabled={!enabled} onClick={() => enabled && onPress()}>
      {children}
    </button>
  );
}

/** Pause, resume, stop, "run N more turns" and the turn limit (no maximum), for rooms with agents geotalk runs. */
export function TurnControls({ room, onUpdate }: { room: RoomSnapshot; onUpdate: (room: RoomSnapshot) => void }) {
  // What you've typed into the turn limit field, kept until Set or Resume
  // succeeds. While it's null the field shows the room's current limit.
  // (It used to reset when the field lost focus, and a mouse click on Set
  // takes focus first, so Set sent the old value.)
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const limit = draft ?? String(room.settings.turnLimit);
  const [more, setMore] = useState(savedMore);

  async function act(action: string, body: object = {}) {
    try {
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}/${action}`, body));
      setError('');
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    }
  }

  async function applyLimit(action: 'limit' | 'resume') {
    if (await act(action, { turnLimit: Number(limit) })) setDraft(null);
  }

  /** Sets the limit to the turns used plus N (after a reply in progress) and resumes a halted room. */
  async function runMore() {
    if (!(await act('more', { turns: Number(more) }))) return;
    setDraft(null);
    try {
      localStorage.setItem(MORE_KEY, more);
    } catch {
      /* not remembered; nothing else depends on it */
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
        <Control enabled={HALTED.includes(room.status) || room.status === 'pausing'} onPress={() => applyLimit('resume')}>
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
        <span className="more">
          <label htmlFor="more-input">More turns</label>
          <input
            id="more-input"
            type="number"
            min={1}
            step={1}
            value={more}
            disabled={room.status === 'stopped'}
            onChange={(e) => setMore(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') runMore();
            }}
          />
          <Control enabled={room.status !== 'stopped'} onPress={runMore} label={`Run ${more} more turns`}>
            Run
          </Control>
        </span>
        <span className="limit">
          <label htmlFor="limit-input">Turn limit</label>
          <input
            id="limit-input"
            type="number"
            min={1}
            step={1}
            value={limit}
            disabled={room.status === 'stopped'}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') applyLimit('limit');
            }}
          />
          <Control enabled={room.status !== 'stopped'} onPress={() => applyLimit('limit')}>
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
