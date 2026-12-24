// The board page: on the left the open room's participants and options, then
// the room list; beside it the open room's dialogue (or the new-room form). State comes from /api/state and stays current through
// the server's live updates (/api/events).

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api.ts';
import { ArchiveView } from './components/ArchiveView.tsx';
import { ConnectionsView } from './components/ConnectionsView.tsx';
import { NewRoomForm } from './components/NewRoomForm.tsx';
import { RoomList } from './components/RoomList.tsx';
import { RoomSide } from './components/RoomSide.tsx';
import { RoomView } from './components/RoomView.tsx';
import type { AppState, Boot, RoomSnapshot, RoomSummary, Summary, View } from './types.ts';

type Live = 'connecting' | 'live' | 'reconnecting';
type LiveEvent = { type: 'room'; summary: RoomSummary; room: RoomSnapshot } | { type: 'connections'; apps: AppState[] };

/** The views with `next` in place, unless a newer state of that room is already there. */
function withView(prev: Record<string, View>, next: View): Record<string, View> {
  const known = prev[next.id];
  if (known && !known.readOnly && !next.readOnly && known.revision > next.revision) return prev;
  return { ...prev, [next.id]: next };
}

export function App() {
  const [boot, setBoot] = useState<Boot | null>(null);
  const [summaries, setSummaries] = useState<Record<string, Summary>>({});
  const [views, setViews] = useState<Record<string, View>>({});
  const [selected, setSelected] = useState<string | null>(null);
  /** What the main area shows when no room is open. */
  const [panel, setPanel] = useState<'new' | 'connections' | null>(null);
  const [apps, setApps] = useState<AppState[] | null>(null);
  const [live, setLive] = useState<Live>('connecting');
  const [error, setError] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const summariesRef = useRef(summaries);
  summariesRef.current = summaries;

  /** Read out by screen readers (the live region at the bottom of the page). */
  const announce = useCallback((text: string) => {
    setAnnouncement('');
    setTimeout(() => setAnnouncement(text), 50);
  }, []);

  const loadState = useCallback(async () => {
    const s = await api<Boot & { rooms: Summary[] }>('/api/state');
    setBoot({ testBoard: s.testBoard, agents: s.agents, limits: s.limits, runsDir: s.runsDir });
    setSummaries(Object.fromEntries(s.rooms.map((r) => [r.id, r])));
  }, []);

  const loadView = useCallback(async (id: string) => {
    const v = await api<View>(`/api/rooms/${id}`);
    setViews((prev) => withView(prev, v));
  }, []);

  const putRoom = useCallback((room: RoomSnapshot, summary?: RoomSummary) => {
    setViews((prev) => withView(prev, room));
    if (summary) setSummaries((prev) => ({ ...prev, [room.id]: summary }));
  }, []);

  useEffect(() => {
    loadState().catch((err) => setError(errorText(err)));
  }, [loadState]);

  const boardName = boot?.testBoard ? 'GeoTalk test board' : 'GeoTalk';
  useEffect(() => {
    if (boot?.testBoard) document.title = 'GeoTalk test board';
  }, [boot?.testBoard]);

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
      const data = JSON.parse(e.data) as LiveEvent;
      if (data.type === 'connections') setApps(data.apps);
      if (data.type !== 'room') return;
      const before = summariesRef.current[data.room.id];
      // The open room reads its new messages out itself (RoomView).
      if (data.summary.needsYou && !(before && !before.readOnly && before.needsYou) && selectedRef.current !== data.room.id) {
        announce(`Room ${data.summary.number}, ${data.summary.title}, needs you.`);
      }
      putRoom(data.room, data.summary);
    };
    return () => source.close();
  }, [loadState, loadView, putRoom, announce]);

  function show(next: 'new' | 'connections') {
    setPanel(next);
    setSelected(null);
  }

  function select(id: string) {
    setPanel(null);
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
        <h1>{boardName}</h1>
        <span className="sub">Rooms where agents talk while you watch and mediate</span>
        <span className={`live ${live === 'live' ? 'on' : 'off'}`} title="Connection to the local server">
          {live === 'live' ? 'live' : live === 'connecting' ? 'connecting…' : 'reconnecting…'}
        </span>
      </header>

      <div className="layout">
        <aside className="side">
          <div className="side-top">
            <button
              type="button"
              className="primary wide"
              aria-pressed={panel === 'new'}
              onClick={() => show('new')}
            >
              New room
            </button>
            <button type="button" className="wide" aria-pressed={panel === 'connections'} onClick={() => show('connections')}>
              Connections
            </button>
          </div>
          {view && !view.readOnly && boot && (
            <RoomSide key={view.id} room={view} boot={boot} apps={apps ?? []} announce={announce} onUpdate={(room) => putRoom(room)} />
          )}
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
          {panel === 'connections' ? (
            <ConnectionsView apps={apps} live={live === 'live'} onApps={setApps} onOpenRoom={select} announce={announce} />
          ) : panel === 'new' && boot ? (
            <NewRoomForm
              boot={boot}
              onCancel={() => setPanel(null)}
              onCreated={(room) => {
                putRoom(room);
                setPanel(null);
                setSelected(room.id);
              }}
            />
          ) : view && boot ? (
            view.readOnly ? (
              <ArchiveView log={view} runsDir={boot.runsDir} />
            ) : (
              <RoomView room={view} announce={announce} onUpdate={(room) => putRoom(room)} />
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
