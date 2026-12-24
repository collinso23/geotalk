import { useState } from 'react';
import { api, errorText } from '../api.ts';
import type { RoomSnapshot } from '../types.ts';

/**
 * For rooms with app sessions in them: how many posts apps may still make
 * before you post again. The turn limit doesn't count those. A room without
 * agents geotalk runs has no turn controls, so its Stop button is here.
 */
interface Props {
  room: RoomSnapshot;
  hasAgents: boolean;
  /** How many of the room's sessions are waiting now. */
  listening: number;
  onUpdate: (room: RoomSnapshot) => void;
}

export function AppLimit({ room, hasAgents, listening, onUpdate }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const stopped = room.status === 'stopped';
  const spent = room.appPostsLeft === 0 && !stopped;
  const waiting = listening === 0 ? 'Post in the room or raise the limit.' : `${listening} session${listening === 1 ? ' is' : 's are'} waiting for you.`;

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
      <span className={spent ? 'spent' : undefined}>
        {spent ? `App posts used up. ${waiting}` : `Apps can post ${room.appPostsLeft} more before you post again`}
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
              if (!stopped && confirm('Stop this room? It cannot be resumed.')) act('stop', {});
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
