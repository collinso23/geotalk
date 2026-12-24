import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { letter } from '../format.ts';
import type { Boot, RoomSnapshot } from '../types.ts';
import { ModelPicker } from './ModelPicker.tsx';

interface Row {
  key: number;
  kind: string;
  model: string;
  brief: string;
}

const MAX_AGENTS = 12;

export function NewRoomForm({ boot, onCreated, onCancel }: { boot: Boot; onCreated: (room: RoomSnapshot) => void; onCancel: () => void }) {
  const available = boot.agents.filter((a) => a.available).map((a) => a.kind as string);
  const pick = (prefs: string[]) => prefs.find((k) => available.includes(k)) ?? available[0] ?? 'echo';
  const nextKey = useRef(3);
  const [rows, setRows] = useState<Row[]>(() => [
    { key: 1, kind: pick(['claude', 'codex', 'echo']), model: '', brief: '' },
    { key: 2, kind: pick(['codex', 'claude', 'echo']), model: '', brief: '' },
  ]);
  const [title, setTitle] = useState('');
  const [turnLimit, setTurnLimit] = useState(boot.limits.defaultTurnLimit);
  const [announceLabels, setAnnounceLabels] = useState(true);
  const [anonymous, setAnonymous] = useState(true);
  const [opening, setOpening] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => heading.current?.focus(), []);

  const update = (key: number, change: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const moveUp = (i: number) => setRows((rs) => (i <= 0 ? rs : [...rs.slice(0, i - 1), rs[i], rs[i - 1], ...rs.slice(i + 1)]));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const room = await api<RoomSnapshot>('/api/rooms', {
        title,
        agents: rows.map((r) => ({ kind: r.kind, model: r.model.trim(), brief: r.brief })),
        turnLimit,
        announceLabels,
        anonymous,
        opening,
      });
      onCreated(room);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel new-room" onSubmit={submit} autoComplete="off" aria-labelledby="new-room-h">
      <h2 id="new-room-h" tabIndex={-1} ref={heading}>
        New room
      </h2>
      <label>
        Title (optional)
        <input value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} placeholder="Defaults to the first line of the opening message" />
      </label>

      <fieldset className="agents">
        <legend>Agents geotalk runs, in speaking order</legend>
        {rows.length === 0 && <p className="hint">None. You and any participant that joins post and read through the routes.</p>}
        <ol>
          {rows.map((r, i) => (
            <li key={r.key}>
              <fieldset className={`slot c${i % 6}`}>
                <legend>Agent {letter(i)}</legend>
                <div className="row">
                  <label>
                    Agent
                    <select value={r.kind} onChange={(e) => update(r.key, { kind: e.target.value, model: '' })}>
                      {boot.agents.map((a) => (
                        <option key={a.kind} value={a.kind} disabled={!a.available} title={a.version ? `${a.version}\n${a.path}` : undefined}>
                          {a.available ? a.label : `${a.label} (not found)`}
                        </option>
                      ))}
                    </select>
                  </label>
                  <ModelPicker key={r.kind} agent={boot.agents.find((a) => a.kind === r.kind)} value={r.model} onChange={(model) => update(r.key, { model })} />
                </div>
                <label>
                  Brief (optional)
                  <textarea rows={2} value={r.brief} placeholder="Sent once, at the top of this agent's first input" onChange={(e) => update(r.key, { brief: e.target.value })} />
                </label>
                <div className="buttons">
                  <button type="button" disabled={i === 0} onClick={() => moveUp(i)} aria-label={`Move Agent ${letter(i)} up`}>
                    Move up
                  </button>
                  <button type="button" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label={`Remove Agent ${letter(i)}`}>
                    Remove
                  </button>
                </div>
              </fieldset>
            </li>
          ))}
        </ol>
        <button
          type="button"
          disabled={rows.length >= MAX_AGENTS}
          onClick={() => setRows((rs) => [...rs, { key: nextKey.current++, kind: pick(['echo']), model: '', brief: '' }])}
        >
          Add agent
        </button>
      </fieldset>

      <div className="row">
        <label>
          Turn limit
          <input type="number" min={1} step={1} value={turnLimit} onChange={(e) => setTurnLimit(Number(e.target.value))} />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
        <span>
          Anonymous <span className="hint">(agents don’t see which app or model anyone is; you do. Can’t be changed later.)</span>
        </span>
      </label>
      <label className="check">
        <input type="checkbox" checked={announceLabels} onChange={(e) => setAnnounceLabels(e.target.checked)} />
        <span>
          Tell each agent its label <span className="hint">(adds “You are Agent A. Each message below is labeled with its sender.” to its first input)</span>
        </span>
      </label>
      <label>
        Opening message (optional)
        <textarea rows={4} value={opening} onChange={(e) => setOpening(e.target.value)} placeholder="Set the topic. Everyone in the room receives it from the Mediator, and the first agent replies." />
      </label>
      <div className="buttons">
        <button type="submit" className="primary" disabled={busy}>
          Create room
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
