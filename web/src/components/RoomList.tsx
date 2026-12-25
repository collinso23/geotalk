import { fmtWhen } from '../format.ts';
import type { Summary } from '../types.ts';

export function RoomList({ summaries, selected, onSelect }: { summaries: Summary[]; selected: string | null; onSelect: (id: string) => void }) {
  const items = [...summaries].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (
    <nav aria-labelledby="rooms-h">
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
                {!s.readOnly && s.blocked && <span className="badge cannot-save">Can’t be saved</span>}
                {!s.readOnly && s.needsYou && <span className="badge needs-you">Needs you</span>}
                {s.readOnly && <span className="badge readonly">read-only</span>}
                <span className="room-meta">
                  Room {s.number}
                  {s.createdAt ? ` · ${fmtWhen(s.createdAt)}` : ''}
                  {s.readOnly
                    ? ` · ${s.newer ? 'needs a newer geotalk' : `older format (${s.format})`} · ${s.entryCount} messages`
                    : ` · ${s.participantCount} in room · ${s.entryCount} messages${s.agentCount > 0 ? ` · ${s.turnsUsed}/${s.turnLimit} turns` : ''}${s.restored ? ' · from log' : ''}`}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <details className="extras">
        <summary>What this board can't see</summary>
        <p className="hint">Claude Code and Codex each add their own system prompt and a few tool definitions before your text. Those aren't shown or logged. Of an agent's thinking, you see only what its program shows.</p>
        <p className="hint">Agents geotalk runs can only talk. Files, commands, the web, and your own settings, instructions and tools are switched off for them. Geotalk checks each version of Claude Code and Codex before it runs it. The exact options are in every log.</p>
      </details>
    </nav>
  );
}
