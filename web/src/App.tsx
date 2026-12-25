// The board page: panels you can move and resize, for the rooms, the open room's
// participants and options, and its dialogue (or the new-room form). State comes
// from /api/state and stays current through the server's live updates (/api/events).

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api.ts';
import { ArchiveView } from './components/ArchiveView.tsx';
import { ConnectionsView } from './components/ConnectionsView.tsx';
import { NewRoomForm } from './components/NewRoomForm.tsx';
import { Participants } from './components/Participants.tsx';
import { RoomList } from './components/RoomList.tsx';
import { RoomOptions } from './components/RoomOptions.tsx';
import { RoomView } from './components/RoomView.tsx';
import { Panel, PanelArea, PanelsMenu } from './panels/Panels.tsx';
import type { AgentInfo, AppState, Boot, LivePieces, RoomSnapshot, RoomSummary, Summary, View } from './types.ts';

type Live = 'connecting' | 'live' | 'reconnecting';
type LiveEvent =
  | { type: 'room'; summary: RoomSummary; room: RoomSnapshot }
  | { type: 'live'; live: LivePieces }
  | { type: 'agents'; agents: AgentInfo[] }
  | { type: 'connections'; apps: AppState[] };

/** The views with `next` in place, unless a newer state of that room is already there. */
function withView(prev: Record<string, View>, next: View): Record<string, View> {
  const known = prev[next.id];
  if (known && !known.readOnly && !next.readOnly && known.revision > next.revision) return prev;
  return { ...prev, [next.id]: next };
}

/** The views with the latest pieces of a turn in progress. Those of a turn that isn't shown any more, or not yet, are left out: the room itself follows. */
function withPieces(prev: Record<string, View>, { id, revision, participant, turn, pieces }: LivePieces): Record<string, View> {
  const known = prev[id];
  if (!known || known.readOnly || !known.active || known.revision > revision) return prev;
  if (known.active.participant !== participant || known.active.turn !== turn) return prev;
  return { ...prev, [id]: { ...known, revision, active: { ...known.active, pieces } } };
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

  /** Read out by screen readers (the live region at the bottom of the page). What comes at the same moment is read together. */
  const toRead = useRef<string[]>([]);
  const announce = useCallback((text: string) => {
    toRead.current.push(text);
    if (toRead.current.length > 1) return;
    setAnnouncement('');
    setTimeout(() => setAnnouncement(toRead.current.splice(0).join(' ')), 50);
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
      if (data.type === 'live') setViews((prev) => withPieces(prev, data.live));
      if (data.type === 'agents') setBoot((prev) => prev && { ...prev, agents: data.agents });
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
  /** The open room, unless it's a read-only log, which has no options. */
  const room = view && !view.readOnly ? view : undefined;
  const noRoom = view ? 'A read-only log has none.' : 'Nothing here until you open a room.';

  // Opening a room or a form moves focus to it, so keyboard and screen reader users land in it.
  const mainBody = useRef<HTMLDivElement>(null);
  const showing = panel ?? view?.id;
  useEffect(() => {
    if (!showing) return;
    mainBody.current?.focus({ preventScroll: true });
    if (panel) mainBody.current?.parentElement?.scrollIntoView({ block: 'start' });
  }, [showing, panel]);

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
        <button type="button" className="primary" aria-pressed={panel === 'new'} onClick={() => show('new')}>
          New room
        </button>
        <button type="button" aria-pressed={panel === 'connections'} onClick={() => show('connections')}>
          Connections
        </button>
        <PanelsMenu />
      </header>

      <PanelArea>
        <Panel id="rooms" title="Rooms">
          <RoomList summaries={Object.values(summaries)} selected={selected} onSelect={select} />
        </Panel>

        <Panel id="people" title={room ? `Participants (${room.participants.filter((p) => !p.removed).length})` : 'Participants'} contentKey={room?.id}>
          {room && boot ? (
            <Participants room={room} boot={boot} apps={apps ?? []} announce={announce} onUpdate={putRoom} />
          ) : (
            <p className="hint">{noRoom}</p>
          )}
        </Panel>

        <Panel id="options" title="Room options" contentKey={room?.id}>
          {room && boot ? <RoomOptions room={room} boot={boot} apps={apps ?? []} announce={announce} onUpdate={putRoom} /> : <p className="hint">{noRoom}</p>}
        </Panel>

        <Panel
          id="main"
          title={
            panel === 'connections' ? (
              'Connections'
            ) : panel === 'new' ? (
              'New room'
            ) : view ? (
              <>
                <span className="room-number">Room {view.number}</span> {view.title}
              </>
            ) : (
              'Dialogue'
            )
          }
          contentKey={panel ?? (view?.readOnly ? view.id : 'room')}
          bodyRef={mainBody}
        >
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
              <RoomView room={view} apps={apps ?? []} announce={announce} onUpdate={putRoom} />
            )
          ) : (
            <div className="empty">{selected ? 'Loading…' : 'Create a room, or pick one from the list.'}</div>
          )}
        </Panel>
      </PanelArea>

      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
    </>
  );
}
