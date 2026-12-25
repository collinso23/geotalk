import { useState } from 'react';
import { BLOCKED_NOTE } from '../../../src/room.ts';
import { api, errorText } from '../api.ts';
import type { RoomSnapshot } from '../types.ts';

/** A room that couldn't be saved, and the button that rebuilds it from its log. */
export function BlockedNote({ room, onUpdate }: { room: RoomSnapshot; onUpdate: (room: RoomSnapshot) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!room.blocked) return null;

  async function tryAgain() {
    if (busy) return;
    setBusy(true);
    try {
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}/try-again`, {}));
      setError('');
    } catch (err) {
      const text = errorText(err);
      setError(text === BLOCKED_NOTE ? 'It still can’t be saved.' : text);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="blocked-note" role="status">
      <p>
        <strong>Geotalk couldn’t save this room.</strong> You see what was saved. Nobody can post or read here until it works again. You can still switch file changes off.{' '}
        <span className="hint">({room.blocked.reason})</span>
      </p>
      <button type="button" className="primary" aria-disabled={busy} onClick={tryAgain}>
        {busy ? 'Trying…' : 'Try again'}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
