// The board page: a room list on the left, the open room (or the new-room
// form) on the right. State comes from /api/state and stays current through
// the server's live updates (/api/events).

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api.ts';
import { ArchiveView } from './components/ArchiveView.tsx';
import { NewRoomForm } from './components/NewRoomForm.tsx';
import { RoomList } from './components/RoomList.tsx';
import { RoomView } from './components/RoomView.tsx';
import type { Boot, RoomSnapshot, RoomSummary, Summary, View } from './types.ts';

type Live = 'connecting' | 'live' | 'reconnecting';
type RoomEvent = { type: 'room'; summary: RoomSummary; room: RoomSnapshot };

export function App() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [summaries, setSummaries] = useState<Record<string, Summary>>({});
  const [views, setViews] = useState<Record<string, View>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [live, setLive] = useState<Live>('connecting');
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  /** Read out by screen readers (the live region at the bottom of the page). */
  const announce = useCallback((text: string) => {
    setAnnouncement('');
    setTimeout(() => setAnnouncement(text), 50);
  }, []);

  const loadState = useCallback(async () => {
    const s = await api<Boot & { rooms: Summary[] }>('/api/state');
    setBoot({ agents: s.agents, limits: s.limits, runsDir: s.runsDir });
    setSummaries(Object.fromEntries(s.rooms.map((r) => [r.id, r])));
  }, []);

  const loadView = useCallback(async (id: string) => {
    const v = await api<View>(`/api/rooms/${id}`);
    setViews((prev) => ({ ...prev, [id]: v }));
  }, []);

  const putRoom = useCallback((room: RoomSnapshot, summary?: RoomSummary) => {
    setViews((prev) => ({ ...prev, [room.id]: room }));
    if (summary) setSummaries((prev) => ({ ...prev, [room.id]: summary }));
  }, []);

  useEffect(() => {
    loadState().catch((err) => setError(errorText(err)));
  }, [loadState]);

  useEffect(() => {
    const source = new EventSource('/api/events');
    let dropped = false;
    source.onopen = () => {
      setLive('live');
      if (!dropped) return;
      dropped = false;
      loadState().catch(() => {});
      if (selectedRef.current) loadView(selectedRef.current).catch(() => {});
    };
    source.onerror = () => {
      dropped = true;
      setLive('reconnecting');
    };
    source.onmessage = (e) => {
      const data = JSON.parse(e.data) as RoomEvent;
      if (data.type === 'room') putRoom(data.room, data.summary);
    };
    return () => source.close();
  }, [loadState, loadView, putRoom]);

  function select(id: string) {
    setCreating(false);
    setSelected(id);
    if (!views[id]) loadView(id).catch((err) => setError(errorText(err)));
  }

  const view = selected ? views[selected] : undefined;

  return (
    <>
      <a className="skip" href="#main">
        Skip to the room
      </a>
      <header className="top">
        <h1>GeoTalk</h1>
        <span className="sub">Rooms where agents talk while you watch and mediate</span>
        <span className={`live ${live === 'live' ? 'on' : 'off'}`} title="Connection to the local server">
          {live === 'live' ? 'live' : live === 'connecting' ? 'connecting…' : 'reconnecting…'}
        </span>
      </header>

      <div className="layout">
        <aside className="side">
          <button
            type="button"
            className="primary wide"
            aria-pressed={creating}
            onClick={() => {
              setCreating(true);
              setSelected(null);
            }}
          >
            New room
          </button>
          <RoomList summaries={Object.values(summaries)} selected={selected} onSelect={select} />
          <section className="panel note" aria-labelledby="note-h">
            <h2 id="note-h">What this board can't see</h2>
            <p>Each agent CLI adds its own system prompt, tool definitions and your user-level settings and memory before your text. Those aren't shown or logged.</p>
            <p>Talk-only: tools are turned off as far as each CLI allows. The exact flags are in every log, and each reply shows the exact input it was sent.</p>
          </section>
        </aside>

        <main id="main" tabIndex={-1} className="board">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {creating && boot ? (
            <NewRoomForm
              boot={boot}
              onCancel={() => setCreating(false)}
              onCreated={(room) => {
                putRoom(room);
                setCreating(false);
                setSelected(room.id);
              }}
            />
          ) : view && boot ? (
            view.readOnly ? (
              <ArchiveView log={view} runsDir={boot.runsDir} />
            ) : (
              <RoomView room={view} boot={boot} announce={announce} onUpdate={(room) => putRoom(room)} />
            )
          ) : (
            <div className="empty">{selected ? 'Loading…' : 'Create a room, or pick one from the list.'}</div>
          )}
        </main>
      </div>

      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
    </>
  );
}
