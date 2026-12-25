import { useState, type FormEvent } from 'react';
import { membersOf, sessionDoing, sessionOf, useNow } from '../format.ts';
import { BLOCKED_NOTE, isMember } from '../../../src/room.ts';
import { switchChanges } from '../switchChanges.ts';
import type { AppState, ParticipantView, RoomSnapshot } from '../types.ts';
import type { Drafts } from '../useDrafts.ts';

const YOU_MAY_POST = ['waiting', 'paused', 'finished', 'failed'];
export const mayPost = (room: RoomSnapshot): boolean => YOU_MAY_POST.includes(room.status) && !room.blocked;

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
      return `Resume lets ${next} try again, with your post if you write one.`;
    case 'stopped':
      return 'This room has ended.';
    default:
      return 'Pause to post a message.';
  }
}

interface Props {
  room: RoomSnapshot;
  apps: AppState[];
  drafts: Drafts;
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

/** You post as the Mediator. Ctrl+Enter sends. You can draft while agents reply; sending waits until you may post. */
export function PostBox({ room, apps, drafts, announce, onUpdate }: Props) {
  const draft = drafts.of(room.id);
  const now = useNow();
  const others = membersOf(room).filter((p) => p.id !== 'you');
  // Also who has left since you ticked them: the post stays for them alone, and geotalk refuses it, until you untick them.
  const gone = room.participants.filter((p) => draft.to.includes(p.id) && !others.includes(p));
  const picked = [...others.filter((p) => draft.to.includes(p.id)), ...gone];
  const choose = (to: string[]) => drafts.change(room.id, { to });
  const canPost = mayPost(room);

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (canPost) void drafts.send(room.id);
  }

  return (
    <form className="interject" onSubmit={submit}>
      <label htmlFor="post-text" className="sr-only">
        Message as Mediator
      </label>
      <textarea
        id="post-text"
        rows={3}
        value={draft.text}
        aria-describedby="post-hint"
        placeholder={canPost ? 'Write as the Mediator. Ctrl+Enter sends.' : room.blocked ? 'You can write now, and send once the room can be saved.' : 'You can write now; pause the room to send.'}
        onChange={(e) => drafts.change(room.id, { text: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {others.length + gone.length > 0 && room.status !== 'stopped' && (
        <fieldset className="post-to">
          <legend>For</legend>
          <label className="check">
            <input type="checkbox" checked={draft.to.length === 0} onChange={() => choose([])} />
            <span>Everyone</span>
          </label>
          {[...others, ...gone].map((p) => (
            <label key={p.id} className="check">
              <input
                type="checkbox"
                checked={picked.includes(p)}
                onChange={(e) => choose(e.target.checked ? [...picked.map((x) => x.id), p.id] : picked.filter((x) => x !== p).map((x) => x.id))}
              />
              <span>
                {p.label}
                {gone.includes(p) ? (
                  <span className="gone"> (no longer in this room)</span>
                ) : (
                  p.via === 'app' && <span className="hint"> ({sessionDoing(sessionOf(apps, p), now)})</span>
                )}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <ChangesOff room={room} announce={announce} onUpdate={onUpdate} />
      <div className="interject-row">
        <span id="post-hint" className="hint">
          {gone.length > 0 ? `${gone.map((p) => p.label).join(', ')} left this room after you chose who this is for. Untick ${gone.length === 1 ? 'that name' : 'those names'} to post it.` : hint(room, picked)}
        </span>
        <button type="submit" className="primary" aria-disabled={!canPost || draft.sending}>
          {draft.sending ? 'Posting…' : 'Post as Mediator'}
        </button>
      </div>
      {draft.error && draft.error !== BLOCKED_NOTE && ( // the room says that itself, just above
        <p className="error" role="alert">
          {draft.error}
        </p>
      )}
    </form>
  );
}

/** In a room with app sessions: a post that asks for a change does nothing while the switch is off, and you should see that here. */
function ChangesOff({ room, announce, onUpdate }: Pick<Props, 'room' | 'announce' | 'onUpdate'>) {
  const [error, setError] = useState('');
  const hasApps = room.participants.some((p) => p.via === 'app' && isMember(p));
  if (!hasApps || room.settings.approveChanges || room.status === 'stopped' || room.blocked) return null;
  return (
    <p className="changes-off">
      File changes are off, so this post can’t approve any.{' '}
      <button type="button" onClick={async () => setError(await switchChanges(room, true, announce, onUpdate))}>
        Turn on<span className="sr-only"> file changes in this room</span>
      </button>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </p>
  );
}
