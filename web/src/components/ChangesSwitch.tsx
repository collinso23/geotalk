import { useState } from 'react';
import { api, errorText } from '../api.ts';
import { membersOf } from '../format.ts';
import type { RoomSnapshot } from '../types.ts';

interface Props {
  room: RoomSnapshot;
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

/**
 * For rooms with app sessions in them: whether your posts here may approve
 * file changes, and which sessions don't know yet that you switched it.
 */
export function ChangesSwitch({ room, announce, onUpdate }: Props) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const on = room.settings.approveChanges;
  const stopped = room.status === 'stopped';
  // One with "to" is about something else (see Entry.notice).
  const notice = room.entries.findLast((e) => e.notice && !e.to);
  const unseen = notice ? membersOf(room).filter((p) => p.via === 'app' && p.readUpTo < notice.seq).map((p) => p.label) : [];

  async function set(next: boolean) {
    if (busy || stopped) return;
    setBusy(true);
    try {
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}/approve-changes`, { on: next }));
      setError('');
      announce(`File changes ${next ? 'on' : 'off'}. The room’s sessions get a notice.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="changes">
      <label className="switch">
        <input type="checkbox" role="switch" checked={on} disabled={stopped} aria-describedby="changes-hint" onChange={(e) => set(e.target.checked)} />
        <span>
          My posts here can approve file changes and commands <span className="hint">({on ? 'on' : 'off'})</span>
        </span>
      </label>
      <p className="hint" id="changes-hint">
        Sessions are told to follow this, but it isn’t a lock: a command already running isn’t interrupted.
      </p>
      {notice && !stopped && (
        <p className={unseen.length > 0 ? 'unseen' : 'hint'}>
          {unseen.length > 0 ? `Not yet seen by ${unseen.join(', ')}.` : 'Every session here has seen the latest change.'}
        </p>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
