import { fmtWhen } from '../format.ts';
import type { Summary } from '../types.ts';

export function RoomList({ summaries, selected, onSelect }: { summaries: Summary[]; selected: string | null; onSelect: (id: string) => void }) {
  const items = [...summaries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <nav className="panel" aria-labelledby="rooms-h">
      <h2 id="rooms-h">Rooms</h2>
      {items.length === 0 ? (
        <p className="hint">None yet. Saved rooms load from the logs when the server starts.</p>
      ) : (
        <ul className="room-list">
          {items.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                className={`room-item${s.id === selected ? ' selected' : ''}`}
                aria-current={s.id === selected ? 'true' : undefined}
                onClick={() => onSelect(s.id)}
              >
                <span className="room-title">{s.title}</span>
                {!s.readOnly && s.agentCount > 0 && <span className={`pill small status-${s.status}`}>{s.status}</span>}
                {!s.readOnly && s.needsYou && <span className="badge needs-you">Needs you</span>}
                {s.readOnly && <span className="badge readonly">read-only</span>}
                <span className="room-meta">
                  Room {s.number}
                  {s.createdAt ? ` · ${fmtWhen(s.createdAt)}` : ''}
                  {s.readOnly
                    ? ` · older format (${s.format}) · ${s.entryCount} messages`
                    : ` · ${s.participantCount} in room · ${s.entryCount} messages${s.agentCount > 0 ? ` · ${s.turnsUsed}/${s.turnLimit} turns` : ''}${s.restored ? ' · from log' : ''}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </nav>
  );
}
