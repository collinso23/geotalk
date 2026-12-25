import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import { membersOf, sessionDoing, sessionOf, useNow } from '../format.ts';
import type { AppState, Entry, ParticipantView, RoomSnapshot } from '../types.ts';

const YOU_MAY_POST = ['waiting', 'paused', 'finished', 'failed'];

function hint(room: RoomSnapshot, picked: ParticipantView[]): string {
  if (room.blocked) return 'This room can’t be saved now. You can write; send it once Try again has worked.';
  const hasAgents = room.participants.some((p) => p.agent);
  const next = room.next?.label ?? 'the next agent';
  if (picked.length > 0 && YOU_MAY_POST.includes(room.status)) {
    const names = picked.map((p) => p.label).join(', ');
    const halted = room.status !== 'waiting' && picked.some((p) => p.agent) ? ' Agents geotalk runs answer after you resume the room.' : '';
    return `Everyone sees it, but it wakes only ${names}. If it approves a change, only they may make it.${halted}`;
  }
  switch (room.status) {
    case 'waiting':
      return hasAgents ? 'Goes to everyone in the room. The next agent in order replies at once.' : 'Goes to everyone in the room.';
    case 'paused':
      return `Goes to everyone in the room. ${next} replies first when you resume.`;
    case 'finished':
      return 'Turn limit reached. Post if you like, then use More turns to let the agents go on.';
    case 'failed':
      return `Resume retries ${next} with the same input.`;
    case 'stopped':
      return 'This room has ended.';
    default:
      return 'Pause to post a message.';
  }
}

/** You post as the Mediator. Ctrl+Enter sends. You can draft while agents reply; sending waits until you may post. */
export function PostBox({ room, apps, onUpdate }: { room: RoomSnapshot; apps: AppState[]; onUpdate: (room: RoomSnapshot) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** Who the post is for; nobody means everyone. Kept with its room, because the same ids exist in others. */
  const [pick, setPick] = useState<{ room: string; ids: string[] }>({ room: room.id, ids: [] });
  const now = useNow();
  const others = membersOf(room).filter((p) => p.id !== 'you');
  const picked = pick.room === room.id ? others.filter((p) => pick.ids.includes(p.id)) : [];
  const choose = (ids: string[]) => setPick({ room: room.id, ids });
  const canPost = YOU_MAY_POST.includes(room.status) && !room.blocked;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!text.trim() || !canPost) return;
    setBusy(true);
    try {
      await api<Entry>(`/api/rooms/${room.id}/post`, { as: 'you', text, to: picked.length > 0 ? picked.map((p) => p.id) : undefined });
      setText('');
      choose([]); // back to everyone, so nobody is left out by accident
      setError('');
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}`));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="interject" onSubmit={submit}>
      <label htmlFor="post-text" className="sr-only">
        Message as Mediator
      </label>
      <textarea
        id="post-text"
        rows={3}
        value={text}
        aria-describedby="post-hint"
        placeholder={canPost ? 'Write as the Mediator. Ctrl+Enter sends.' : room.blocked ? 'You can write now, and send once the room can be saved.' : 'You can write now; pause the room to send.'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {others.length > 0 && room.status !== 'stopped' && (
        <fieldset className="post-to">
          <legend>For</legend>
          <label className="check">
            <input type="checkbox" checked={picked.length === 0} onChange={() => choose([])} />
            <span>Everyone</span>
          </label>
          {others.map((p) => (
            <label key={p.id} className="check">
              <input
                type="checkbox"
                checked={picked.includes(p)}
                onChange={(e) => choose(e.target.checked ? [...picked.map((x) => x.id), p.id] : picked.filter((x) => x !== p).map((x) => x.id))}
              />
              <span>
                {p.label}
                {p.via === 'app' && <span className="hint"> ({sessionDoing(sessionOf(apps, p), now)})</span>}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="interject-row">
        <span id="post-hint" className="hint">
          {hint(room, picked)}
        </span>
        <button type="submit" className="primary" aria-disabled={!canPost || busy}>
          Post as Mediator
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
