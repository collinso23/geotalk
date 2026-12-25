// The board page: panels you can move and resize, for the rooms, the open room's
// participants and options, and its dialogue (or the new-room form). State comes
// from /api/state and stays current through the server's live updates (/api/events).

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from './api.ts';
import { membersOf } from './format.ts';
import { readLink, roomOf, type MessageLink } from './links.ts';
import { ArchiveView } from './components/ArchiveView.tsx';
import { BoardNotes } from './components/BoardNotes.tsx';
import { ConnectionsView } from './components/ConnectionsView.tsx';
import { NewRoomForm } from './components/NewRoomForm.tsx';
import { Participants } from './components/Participants.tsx';
import { RoomList } from './components/RoomList.tsx';
import { RoomOptions } from './components/RoomOptions.tsx';
import { RoomView } from './components/RoomView.tsx';
import { Panel, PanelArea, PanelsMenu } from './panels/Panels.tsx';
import { useDrafts } from './useDrafts.ts';
import type { AgentInfo, AppState, Boot, LivePieces, LogProblem, RoomSnapshot, RoomSummary, Summary, View } from './types.ts';

type Live = 'connecting' | 'live' | 'reconnecting';
type LiveEvent =
  | { type: 'room'; summary: RoomSummary; room: RoomSnapshot }
  | { type: 'live'; live: LivePieces }
  | { type: 'agents'; agents: AgentInfo[] }
  | { type: 'connections'; apps: AppState[]; problem: LogProblem };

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
  const [problem, setProblem] = useState<LogProblem>(null);
  const [live, setLive] = useState<Live>('connecting');
  const [error, setError] = useState('');
  /** How the last fetch of each room went. A room that isn't 'ok' may show old messages. */
  const [fetched, setFetched] = useState<Record<string, 'busy' | 'ok' | 'failed'>>({});
  const fetches = useRef<Record<string, number>>({});
  /** The link you followed, and the message to go to once its room is there. */
  const [link, setLink] = useState<MessageLink | null>(() => readLink(location.hash));
  const [goTo, setGoTo] = useState<{ room: string; message: number } | null>(null);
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

  /** Fetches a room's current state. What the page had until then stays visible, and the page says that it may be old. */
  const loadView = useCallback(async (id: string) => {
    const n = (fetches.current[id] = (fetches.current[id] ?? 0) + 1);
    const done = (how: 'busy' | 'ok' | 'failed') => n === fetches.current[id] && setFetched((prev) => ({ ...prev, [id]: how }));
    done('busy');
    try {
      const v = await api<View>(`/api/rooms/${id}`);
      setViews((prev) => withView(prev, v));
      done('ok');
    } catch {
      done('failed');
    }
  }, []);

  const putRoom = useCallback((room: RoomSnapshot, summary?: RoomSummary) => {
    setViews((prev) => withView(prev, room));
    setFetched((prev) => (prev[room.id] === 'failed' ? { ...prev, [room.id]: 'ok' } : prev));
    if (summary) setSummaries((prev) => ({ ...prev, [room.id]: summary }));
  }, []);
  const drafts = useDrafts(putRoom);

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
      if (selectedRef.current) void loadView(selectedRef.current); // the others are fetched when you open them
    };
    source.onerror = () => {
      dropped = true;
      setLive('reconnecting');
    };
    source.onmessage = (e) => {
      const data = JSON.parse(e.data) as LiveEvent;
      if (data.type === 'connections') {
        setApps(data.apps);
        setProblem(data.problem);
      }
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

  const select = useCallback(
    (id: string) => {
      setPanel(null);
      setSelected(id);
      setGoTo(null);
      void loadView(id); // always: what the page has of it can be old
    },
    [loadView],
  );

  useEffect(() => {
    const follow = () => {
      const next = readLink(location.hash);
      if (next) setLink(next);
    };
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  // A link can be there before the list of rooms is.
  useEffect(() => {
    if (!link || !boot) return;
    setLink(null);
    const room = roomOf(link, Object.values(summaries));
    if (!room) {
      setError(`There is no room ${link.room}, which the link is for.`);
      return;
    }
    setError('');
    if (selectedRef.current !== room.id) select(room.id);
    else void loadView(room.id); // the message may be newer than what the page has
    setGoTo({ room: room.id, message: link.message });
  }, [link, boot, summaries, select, loadView]);

  const view = selected ? views[selected] : undefined;
  const state = selected ? fetched[selected] : undefined;
  /** You followed a link to a message that isn't there, now that the room is up to date. */
  const missing = goTo && view && !view.readOnly && goTo.room === view.id && state === 'ok' && !view.entries.some((e) => e.seq === goTo.message);
  /** The open room, unless it's a read-only log, which has no options. */
  const room = view && !view.readOnly ? view : undefined;
  const noRoom = view ? 'A read-only log has none.' : 'Nothing here until you open a room.';

  // Opening a room or a form moves focus to it, so keyboard and screen reader users land in it.
  const mainBody = useRef<HTMLDivElement>(null);
  const showing = panel ?? view?.id;
  useEffect(() => {
    if (!showing) return;
    // Already in it, on a message that a link goes to.
    if (!mainBody.current?.contains(document.activeElement)) mainBody.current?.focus({ preventScroll: true });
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

      <BoardNotes apps={apps ?? []} problem={problem} onApps={setApps} />

      <PanelArea>
        <Panel id="rooms" title="Rooms">
          <RoomList summaries={Object.values(summaries)} selected={selected} onSelect={select} />
        </Panel>

        <Panel id="people" title={room ? `Participants (${membersOf(room).length})` : 'Participants'} contentKey={room?.id}>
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
          {view && (state === 'failed' || (live === 'reconnecting' && !view.readOnly)) && (
            <p className="stale" role="status">
              Geotalk doesn’t answer, so this may be out of date.{' '}
              <button type="button" onClick={() => void loadView(view.id)}>
                Try again
              </button>
            </p>
          )}
          {view && state === 'busy' && <p className="fetching" role="status">Getting the latest messages…</p>}
          {missing && (
            <p className="error" role="alert">
              This room has no message {goTo.message}.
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
              <RoomView room={view} apps={apps ?? []} drafts={drafts} goTo={goTo?.room === view.id ? goTo : null} announce={announce} onUpdate={putRoom} />
            )
          ) : (
            <div className="empty">
              {!selected ? (
                'Create a room, or pick one from the list.'
              ) : state === 'failed' ? (
                <>
                  Geotalk couldn’t open this room.{' '}
                  <button type="button" onClick={() => void loadView(selected)}>
                    Try again
                  </button>
                </>
              ) : (
                'Loading…'
              )}
            </div>
          )}
        </Panel>
      </PanelArea>

      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>
    </>
  );
}
