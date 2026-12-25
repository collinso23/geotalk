import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { colorOf, fmtTime, fmtWhen, labelOf, membersOf, sessionDoing, sessionOf, useNow, VIA_TEXT } from '../format.ts';
import { ModelPicker } from './ModelPicker.tsx';
import type { AppState, Boot, KnownSession, Participant, ParticipantView, RoomSnapshot } from '../types.ts';

interface Props {
  room: RoomSnapshot;
  boot: Boot;
  apps: AppState[];
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

export function Participants({ room, boot, apps, announce, onUpdate }: Props) {
  const now = useNow();
  const appName = (who: string) => apps.find((a) => a.app === who)?.label ?? who;
  /** Which app or agent this is, and for app sessions what they're doing now. */
  const kind = (p: ParticipantView) => {
    if (p.via !== 'app') return `${p.who} · ${VIA_TEXT[p.via]}`;
    const s = sessionOf(apps, p);
    return `${appName(p.who)} · ${sessionDoing(s, now)}${s && !s.connected ? ' (session closed)' : ''}`;
  };
  const left = room.participants.filter((p) => p.retired);
  const temps = room.participants.filter((p) => p.temp);
  const remove = (p: ParticipantView) =>
    p.id !== 'you' && room.status !== 'stopped' && <RemoveButton room={room} person={p} doing={doingText(room, p, sessionOf(apps, p), now)} announce={announce} onUpdate={onUpdate} />;
  return (
    <div className="participants">
      <ul>
        {room.participants.filter((p) => !p.retired && !p.temp).map((p) => (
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
            {p.via === 'app' && <span className="hint which">{whichSession(room, p, sessionOf(apps, p))}</span>}
            {p.askedFor && !p.removed && sessionOf(apps, p)?.connected && (
              <p className="asked" role="status">
                A {appName(p.askedFor.who)} session asked for this place at {fmtTime(p.askedFor.at)}. It was refused, because the session that has it is still open.{' '}
                {p.askedFor.who === p.who ? 'To hand the place over, close this session, then ask again in the other one.' : `Only another ${appName(p.who)} session could take it.`}
              </p>
            )}
            {remove(p)}
          </li>
        ))}
      </ul>
      {temps.length > 0 && (
        <details className="extras">
          <summary>Looking in ({temps.length})</summary>
          <p className="hint">Sessions that have only read here. Agents don’t see them. Each gets a lasting name when it posts or waits here, or when you add it below.</p>
          <ul>
            {temps.map((p) => (
              <li key={p.id} className={`person temp${p.removed ? ' removed' : ''}`}>
                <span className="who">{p.label}</span>
                <span className="hint">{appName(p.who)}{sessionOf(apps, p)?.connected ? '' : ' (session closed)'}</span>
                <span className="hint which">{p.removed ? `removed ${fmtTime(p.removed.at)}: can’t read or post here` : whichSession(room, p, sessionOf(apps, p))}</span>
                {remove(p)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {left.length > 0 && (
        <details className="extras">
          <summary>Left behind ({left.length})</summary>
          <p className="hint">Places whose session took back an earlier name. Agents don’t see them, and only the session that left one can go back to it. Their messages stay.</p>
          <ul>
            {left.map((p) => (
              <li key={p.id} className="person retired">
                <span className="who">{p.label}</span>
                <span className="hint">now {labelOf(room, p.retired!.by)}, since {fmtWhen(p.retired!.at)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {room.status !== 'stopped' && (
        <details className="extras">
          <summary>Add participant</summary>
          <JoinForm room={room} boot={boot} apps={apps} announce={announce} onUpdate={onUpdate} />
        </details>
      )}
    </div>
  );
}

/** When a session last used geotalk and its names elsewhere, so you can tell which of your windows it is. */
function whichSession(room: RoomSnapshot, p: ParticipantView, s: KnownSession | undefined): string {
  const cameIn = p.lastReadAt !== null || room.entries.some((e) => e.author === p.id);
  const elsewhere = (s?.places ?? []).filter((x) => x.id !== room.id).map((x) => `${x.label} in Room ${x.number}`);
  const more = elsewhere.length > 3 ? ` and ${elsewhere.length - 3} more` : '';
  return [
    // The name it told you while it was only looking in, so you can still match its window.
    ...(p.publicId ? [`came in as Temp ${p.id.slice('temp-'.length)}`] : []),
    !cameIn ? 'added, hasn’t come in yet' : s?.lastUsedAt ? `last used geotalk ${fmtWhen(s.lastUsedAt)}` : 'no session known',
    ...(elsewhere.length > 0 ? [`also ${elsewhere.slice(0, 3).join(', ')}${more}`] : []),
  ].join(' · ');
}

/** What someone is doing now, for the question before you remove them. */
function doingText(room: RoomSnapshot, p: ParticipantView, s: KnownSession | undefined, now: number): string {
  if (p.agent) return room.active?.participant === p.id ? 'It’s writing a reply now, which is cut off.' : 'It isn’t writing a reply now.';
  if (p.via !== 'app') return '';
  switch (sessionDoing(s, now)) {
    case 'listening':
      return 'It’s listening now.';
    case 'busy':
      return 'It’s busy: it used geotalk less than a minute ago.';
    case 'away':
      return s?.lastUsedAt ? `It’s away: it last used geotalk ${fmtWhen(s.lastUsedAt)}.` : 'It’s away.';
  }
}

/** Removes someone, or lets them back in. One button, so the keyboard focus stays where it was. */
function RemoveButton({ room, person: p, doing, announce, onUpdate }: Pick<Props, 'room' | 'announce' | 'onUpdate'> & { person: ParticipantView; doing: string }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function press() {
    if (busy) return;
    if (!p.removed && !confirm(`Remove ${p.label} from this room?${doing && ` ${doing}`}\n\nIt can’t read or post here until you let it back in. Its messages stay.`)) return;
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
function sessionsToAdd(apps: AppState[], room: RoomSnapshot, now: number) {
  const found: { link: string; name: string; doing: string }[] = [];
  for (const a of apps.filter((x) => x.on)) {
    for (const s of a.sessions) {
      if (!s.connected || !s.lastUsedAt || room.participants.some((p) => p.link === s.link && !p.temp)) continue;
      const [place] = s.places;
      const where = place ? `${place.label} in Room ${place.number}` : `in no room yet, last used ${fmtTime(s.lastUsedAt)}`;
      found.push({ link: s.link, name: `${a.label}, ${where}`, doing: sessionDoing(s, now) });
    }
  }
  return found;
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
  const sessions = sessionsToAdd(apps, room, useNow());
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
                    {s.name} ({s.doing})
                  </option>
                ))}
              </select>
            </label>
            <p className="hint">
              It gets the whole conversation: {history} message{history === 1 ? '' : 's'}.{chosen && chosen.doing !== 'listening' ? ' It isn’t listening now, so say “check geotalk” there.' : ''}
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
                {membersOf(room)
                  .filter((p) => p.id !== 'you')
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
