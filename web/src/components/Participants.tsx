import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { colorOf, fmtTime, labelOf, sessionState, VIA_TEXT } from '../format.ts';
import { ModelPicker } from './ModelPicker.tsx';
import type { AppState, Boot, Participant, ParticipantView, RoomSnapshot } from '../types.ts';

interface Props {
  room: RoomSnapshot;
  boot: Boot;
  apps: AppState[];
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

export function Participants({ room, boot, apps, announce, onUpdate }: Props) {
  /** Which app or agent this is, and for app sessions what they're doing now. */
  const kind = (p: ParticipantView) =>
    p.via === 'app' ? `${apps.find((a) => a.app === p.who)?.label ?? p.who} · ${sessionState(apps, p)}` : `${p.who} · ${VIA_TEXT[p.via]}`;
  return (
    <section className="panel participants" aria-labelledby="people-h">
      <h3 id="people-h">Participants ({room.participants.filter((p) => !p.removed).length})</h3>
      <ul>
        {room.participants.map((p) => (
          <li key={p.id} className={`person person-${colorOf(room, p.id)}${p.removed ? ' removed' : ''}`}>
            <span className="who">{p.label}</span>
            <span className="hint">
              {kind(p)}
              {p.agent ? ` · ${p.agent.kind}${p.agent.model ? ` (${p.agent.model})` : ''}` : ''}
              {p.parent ? ` · under ${labelOf(room, p.parent)}` : ''}
              {!p.agent && p.id !== 'you' ? ` · reads ${p.view === 'full' ? 'everything' : 'the conversation'}` : ''}
            </span>
            <span className="hint marker">
              {p.id === 'you'
                ? 'sees everything here'
                : p.removed
                  ? `removed ${fmtTime(p.removed.at)}: can’t read or post here`
                  : `read up to #${p.readUpTo} of ${room.entries.length}${p.lastReadAt ? `, last read ${fmtTime(p.lastReadAt)}` : ''}`}
            </span>
            {p.id !== 'you' && room.status !== 'stopped' && <RemoveButton room={room} person={p} announce={announce} onUpdate={onUpdate} />}
          </li>
        ))}
      </ul>
      {room.status !== 'stopped' && (
        <details className="extras">
          <summary>Add participant</summary>
          <JoinForm room={room} boot={boot} apps={apps} announce={announce} onUpdate={onUpdate} />
        </details>
      )}
    </section>
  );
}

/** Removes someone, or lets them back in. One button, so the keyboard focus stays where it was. */
function RemoveButton({ room, person: p, announce, onUpdate }: Pick<Props, 'room' | 'announce' | 'onUpdate'> & { person: ParticipantView }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function press() {
    if (busy) return;
    const cutOff = room.active?.participant === p.id ? ' The reply it is writing is cut off.' : '';
    if (!p.removed && !confirm(`Remove ${p.label} from this room? It can’t read or post here until you let it back in.${cutOff} Its messages stay.`)) return;
    setBusy(true);
    try {
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}/${p.removed ? 'let-back' : 'remove'}`, { participant: p.id }));
      setError('');
      announce(p.removed ? `${p.label} is back in the room.` : `${p.label} was removed.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className={p.removed ? 'small' : 'small danger'} onClick={press}>
        {p.removed ? 'Let back in' : 'Remove'}
        <span className="sr-only">: {p.label}</span>
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** The open sessions that have used geotalk and aren't in this room, each once. */
function sessionsToAdd(apps: AppState[], room: RoomSnapshot) {
  const found = new Map<string, { link: string; name: string; listening: boolean }>();
  for (const a of apps.filter((x) => x.on)) {
    for (const s of a.open.flatMap((c) => c.sessions)) {
      if (!s.lastToolAt || room.participants.some((p) => p.link === s.link)) continue;
      const where = s.place ? `${s.place.label} in Room ${s.place.number}` : `in no room yet, last used ${fmtTime(s.lastToolAt)}`;
      found.set(s.link, { link: s.link, name: `${a.label}, ${where}`, listening: s.listening || found.get(s.link)?.listening === true });
    }
  }
  return [...found.values()];
}

function JoinForm({ room, boot, apps, announce, onUpdate }: Props) {
  const [mode, setMode] = useState<'session' | 'agent' | 'guest'>('session');
  const [link, setLink] = useState('');
  const [kind, setKind] = useState(boot.agents.find((a) => a.available && a.kind !== 'echo')?.kind ?? 'echo');
  const [model, setModel] = useState('');
  const [brief, setBrief] = useState('');
  const [who, setWho] = useState('codex');
  const [via, setVia] = useState('app');
  const [view, setView] = useState<'conversation' | 'full'>('conversation');
  const [label, setLabel] = useState('');
  const [parent, setParent] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { anonymous } = room.settings;
  const sessions = sessionsToAdd(apps, room);
  const chosen = sessions.find((s) => s.link === link);
  const history = room.entries.filter((e) => e.visibility === 'room').length;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (mode === 'session' && sessions.length === 0) return;
    setBusy(true);
    try {
      const common = { label: (!anonymous && label.trim()) || undefined, parent: parent || undefined };
      const body = mode === 'session' ? { session: chosen?.link ?? '' } : mode === 'agent' ? { ...common, agent: { kind, model: model.trim(), brief } } : { ...common, who, via, view: anonymous ? undefined : view };
      const joined = await api<Participant>(`/api/rooms/${room.id}/join`, body);
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}`));
      setLabel('');
      setLink('');
      setError('');
      announce(`${joined.label} joined.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="join" onSubmit={submit} autoComplete="off">
      <fieldset className="choice">
        <legend className="sr-only">Kind of participant</legend>
        <label className="check">
          <input type="radio" name="mode" checked={mode === 'session'} onChange={() => setMode('session')} />
          <span>A connected session <span className="hint">(a Claude Code or Codex session that has used geotalk)</span></span>
        </label>
        <label className="check">
          <input type="radio" name="mode" checked={mode === 'agent'} onChange={() => setMode('agent')} />
          <span>An agent geotalk runs <span className="hint">(takes turns; gets the history on its first turn)</span></span>
        </label>
        <label className="check">
          <input type="radio" name="mode" checked={mode === 'guest'} onChange={() => setMode('guest')} />
          <span>One that connects itself <span className="hint">(a standalone app; posts and reads through the routes)</span></span>
        </label>
      </fieldset>
      {mode === 'session' &&
        (sessions.length === 0 ? (
          <p className="hint">No other session to add. In the session, say “check geotalk” first.</p>
        ) : (
          <>
            <label>
              Session
              <select value={chosen?.link ?? ''} required onChange={(e) => setLink(e.target.value)}>
                <option value="">Choose one</option>
                {sessions.map((s) => (
                  <option key={s.link} value={s.link}>
                    {s.name} ({s.listening ? 'listening' : 'idle'})
                  </option>
                ))}
              </select>
            </label>
            <p className="hint">
              It gets the whole conversation: {history} message{history === 1 ? '' : 's'}.{chosen && !chosen.listening ? ' It isn’t listening now, so say “check geotalk” there.' : ''}
            </p>
          </>
        ))}
      {mode !== 'session' && (
        <>
          <div className="row">
            {mode === 'agent' ? (
              <>
                <label>
                  Agent
                  <select
                    value={kind}
                    onChange={(e) => {
                      setKind(e.target.value as typeof kind);
                      setModel('');
                    }}
                  >
                    {boot.agents.map((a) => (
                      <option key={a.kind} value={a.kind} disabled={!a.available}>
                        {a.available ? a.label : `${a.label} (not found)`}
                      </option>
                    ))}
                  </select>
                </label>
                <ModelPicker key={kind} agent={boot.agents.find((a) => a.kind === kind)} value={model} onChange={setModel} />
              </>
            ) : (
              <>
                <label>
                  Who
                  <select value={who} onChange={(e) => setWho(e.target.value)}>
                    <option value="claude">Claude</option>
                    <option value="codex">Codex</option>
                    <option value="echo">Echo</option>
                  </select>
                </label>
                <label>
                  Connected as
                  <select value={via} onChange={(e) => setVia(e.target.value)}>
                    <option value="app">Standalone app</option>
                    <option value="fake">Fake (no model)</option>
                  </select>
                </label>
              </>
            )}
          </div>
          <div className="row">
            {!anonymous && (
              <label>
                Label{mode === 'agent' ? ' (optional)' : ''}
                <input value={label} maxLength={60} required={mode === 'guest'} onChange={(e) => setLabel(e.target.value)} placeholder={mode === 'agent' ? 'Agent and the next letter' : 'Codex app'} />
              </label>
            )}
            <label>
              Under (subagent of)
              <select value={parent} onChange={(e) => setParent(e.target.value)}>
                <option value="">Nobody</option>
                {room.participants
                  .filter((p) => p.id !== 'you' && !p.removed)
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          {anonymous && <p className="hint">This room is anonymous, so it gets the next letter as its name.</p>}
          {mode === 'guest' && !anonymous && (
            <label>
              What it gets when it reads
              <select value={view} onChange={(e) => setView(e.target.value as typeof view)}>
                <option value="conversation">The conversation: who said what, and when</option>
                <option value="full">Everything you see: exact inputs, tool calls, token counts</option>
              </select>
            </label>
          )}
          {mode === 'agent' && (
            <label>
              Brief (optional)
              <textarea rows={2} value={brief} onChange={(e) => setBrief(e.target.value)} />
            </label>
          )}
        </>
      )}
      <button type="submit" disabled={busy} aria-disabled={mode === 'session' && sessions.length === 0}>
        Add to room
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
