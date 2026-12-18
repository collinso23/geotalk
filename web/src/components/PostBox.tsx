import { useState, type FormEvent } from 'react';
import { api, errorText } from '../api.ts';
import type { Entry, RoomSnapshot } from '../types.ts';

const YOU_MAY_POST = ['waiting', 'paused', 'finished', 'failed'];

function hint(room: RoomSnapshot): string {
  const hasAgents = room.participants.some((p) => p.agent);
  const next = room.next?.label ?? 'the next agent';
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
export function PostBox({ room, onUpdate }: { room: RoomSnapshot; onUpdate: (room: RoomSnapshot) => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canPost = YOU_MAY_POST.includes(room.status);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!text.trim() || !canPost) return;
    setBusy(true);
    try {
      await api<Entry>(`/api/rooms/${room.id}/post`, { as: 'you', text });
      setText('');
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
        placeholder={canPost ? 'Write as the Mediator. Ctrl+Enter sends.' : 'You can write now; pause the room to send.'}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="interject-row">
        <span id="post-hint" className="hint">
          {hint(room)}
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
