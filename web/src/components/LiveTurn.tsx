import { useLayoutEffect, useRef, useState } from 'react';
import { api, errorText } from '../api.ts';
import { colorOf, labelOf, useNow } from '../format.ts';
import type { Piece, RoomSnapshot } from '../types.ts';
import { ToolCallDetails } from './ToolCalls.tsx';

/**
 * The reply being written, piece by piece: each finished thought, paragraph and
 * tool call. It stays between two turns, so a button you're on doesn't go away
 * under you. Screen readers hear that a turn starts and ends (see RoomView), not
 * every piece.
 */
export function LiveTurn({ room, onUpdate }: { room: RoomSnapshot; onUpdate: (room: RoomSnapshot) => void }) {
  const { active } = room;
  const now = useNow(1_000);
  const [error, setError] = useState('');
  const box = useRef<HTMLElement>(null);
  /** You stopped it, or the room can't be saved, and its program is just ending. */
  const stopping = active !== null && ((room.status !== 'running' && room.status !== 'pausing') || room.blocked !== null);

  // When it goes away with the focus in it, the focus moves on to the message box.
  useLayoutEffect(() => {
    const node = box.current;
    return () => {
      if (node?.contains(document.activeElement)) document.getElementById('post-text')?.focus({ preventScroll: true });
    };
  }, []);

  async function stop() {
    try {
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}/stop-reply`, {}));
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  }

  const who = active ? labelOf(room, active.participant) : '';
  return (
    <section className={`live-turn msg-${active ? colorOf(room, active.participant) : ''}`} ref={box} aria-label="Reply in progress">
      <div className="msg-head">
        <span className="dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        {active ? (
          <span>
            <span className="who">{who}</span> {stopping ? 'is being stopped' : `is writing turn ${active.turn}`}
            <span className="hint"> · {Math.max(0, Math.round((now - Date.parse(active.startedAt)) / 1000))} s</span>
          </span>
        ) : (
          <span>The next reply is starting</span>
        )}
        <button type="button" className="small danger" aria-disabled={!active || stopping} onClick={() => active && !stopping && stop()}>
          Stop this reply
        </button>
      </div>
      {active && active.pieces.length > 0 && (
        <ol className="pieces">
          {active.pieces.map((p, i) => (
            <li key={i}>
              <PieceItem piece={p} />
            </li>
          ))}
        </ol>
      )}
      {active && (
        <details className="exact">
          <summary>Text being sent</summary>
          <pre>{active.input}</pre>
        </details>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function PieceItem({ piece: p }: { piece: Piece }) {
  if (p.kind === 'tool') {
    return (
      <details className="msg-tools has-calls">
        <summary>
          {p.call.name}: {p.running ? 'running' : p.call.error === undefined ? 'done' : 'failed'}
        </summary>
        <ToolCallDetails call={p.call} />
      </details>
    );
  }
  if (p.kind === 'text') return <div className="msg-text">{p.text}</div>;
  return (
    <details className="exact">
      <summary>Thinking (partial)</summary>
      <div className="msg-text thinking">{p.text}</div>
    </details>
  );
}
