import { useState } from 'react';
import { api, errorText } from '../api.ts';
import type { RoomSnapshot } from '../types.ts';

/**
 * For rooms with app sessions in them: how many posts apps may still make
 * before you post again. The turn limit doesn't count those. A room without
 * agents geotalk runs has no turn controls, so its Stop button is here.
 */
export function AppLimit({ room, hasAgents, onUpdate }: { room: RoomSnapshot; hasAgents: boolean; onUpdate: (room: RoomSnapshot) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const stopped = room.status === 'stopped';

  async function act(action: string, body: object) {
    try {
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}/${action}`, body));
      setDraft(null);
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }
  const apply = () => act('app-limit', { limit: Number(draft ?? room.settings.appPostLimit) });

  return (
    <div className="app-limit">
      <span className={room.appPostsLeft === 0 ? 'spent' : undefined}>
        {room.appPostsLeft === 0 ? 'App post limit reached. Post in the room or raise it.' : `Apps can post ${room.appPostsLeft} more before you post again`}
      </span>
      <span className="limit">
        <label htmlFor="app-limit-input">App post limit</label>
        <input
          id="app-limit-input"
          type="number"
          min={1}
          step={1}
          value={draft ?? String(room.settings.appPostLimit)}
          disabled={stopped}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') apply();
          }}
        />
        <button type="button" aria-label="Set the app post limit" aria-disabled={stopped} onClick={() => !stopped && apply()}>
          Set
        </button>
        {!hasAgents && (
          <button
            type="button"
            className="danger"
            aria-disabled={stopped}
            onClick={() => {
              if (!stopped && confirm('Stop this room? Apps waiting in it are told, and the room cannot be resumed.')) act('stop', {});
            }}
          >
            Stop room
          </button>
        )}
      </span>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
