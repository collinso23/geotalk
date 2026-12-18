import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { colorOf, fmtTime, labelOf, VIA_TEXT } from '../format.ts';
import { ModelPicker } from './ModelPicker.tsx';
import type { Boot, Participant, RoomSnapshot } from '../types.ts';

interface Props {
  room: RoomSnapshot;
  boot: Boot;
  onUpdate: (room: RoomSnapshot) => void;
}

export function Participants({ room, boot, onUpdate }: Props) {
  return (
    <section className="panel participants" aria-labelledby="people-h">
      <h3 id="people-h">Participants ({room.participants.length})</h3>
      <ul>
        {room.participants.map((p) => (
          <li key={p.id} className={`person person-${colorOf(room, p.id)}`}>
            <span className="who">{p.label}</span>
            <span className="hint">
              {p.who} · {VIA_TEXT[p.via]}
              {p.agent ? ` · ${p.agent.kind}${p.agent.model ? ` (${p.agent.model})` : ''}` : ''}
              {p.parent ? ` · under ${labelOf(room, p.parent)}` : ''}
              {!p.agent && p.id !== 'you' ? ` · reads ${p.view === 'full' ? 'everything' : 'the conversation'}` : ''}
            </span>
            <span className="hint marker">
              {p.id === 'you'
                ? 'sees everything here'
                : `read up to #${p.readUpTo} of ${room.entries.length}${p.lastReadAt ? `, last read ${fmtTime(p.lastReadAt)}` : ''}`}
            </span>
          </li>
        ))}
      </ul>
      {room.status !== 'stopped' && (
        <details className="extras">
          <summary>Add participant</summary>
          <JoinForm room={room} boot={boot} onUpdate={onUpdate} />
        </details>
      )}
    </section>
  );
}

function JoinForm({ room, boot, onUpdate }: Props) {
  const [mode, setMode] = useState<'agent' | 'guest'>('agent');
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
  const nextAgent = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find((l) => !room.participants.some((p) => p.id === l)) ?? 'agent';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const common = { label: label.trim() || undefined, parent: parent || undefined };
      const body = mode === 'agent' ? { ...common, agent: { kind, model: model.trim(), brief } } : { ...common, who, via, view };
      await api<Participant>(`/api/rooms/${room.id}/join`, body);
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}`));
      setLabel('');
      setError('');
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
          <input type="radio" name="mode" checked={mode === 'agent'} onChange={() => setMode('agent')} />
          <span>An agent geotalk runs <span className="hint">(takes turns; gets the history on its first turn)</span></span>
        </label>
        <label className="check">
          <input type="radio" name="mode" checked={mode === 'guest'} onChange={() => setMode('guest')} />
          <span>One that connects itself <span className="hint">(a standalone app; posts and reads through the routes)</span></span>
        </label>
      </fieldset>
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
        <label>
          Label{mode === 'agent' ? ' (optional)' : ''}
          <input value={label} maxLength={60} required={mode === 'guest'} onChange={(e) => setLabel(e.target.value)} placeholder={mode === 'agent' ? `Agent ${nextAgent}` : 'Codex app'} />
        </label>
        <label>
          Under (subagent of)
          <select value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">Nobody</option>
            {room.participants
              .filter((p) => p.id !== 'you')
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
          </select>
        </label>
      </div>
      {mode === 'guest' && (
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
      <button type="submit" disabled={busy}>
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
