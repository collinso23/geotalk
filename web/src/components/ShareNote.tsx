import { useId, useRef, useState, type FormEvent } from 'react';
import { privateKind } from '../../../src/room.ts';
import { api } from '../api.ts';
import { requestFor, type Draft } from '../drafts.ts';
import { labelOf } from '../format.ts';
import type { Entry, RoomSnapshot } from '../types.ts';
import { notSent } from '../useDrafts.ts';
import { mayPost } from './PostBox.tsx';

interface Props {
  room: RoomSnapshot;
  entry: Entry;
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

/** The keyboard can't select in a read-only field, so this one is an ordinary field that refuses every change. */
function refuseChanges(node: HTMLTextAreaElement) {
  const refuse = (ev: Event) => ev.preventDefault();
  node.addEventListener('beforeinput', refuse);
  return () => node.removeEventListener('beforeinput', refuse);
}

/** Posts a part of a private entry, or all of it, in your name. You see what goes out before you post it. */
export function ShareNote({ room, entry: e, announce, onUpdate }: Props) {
  const [open, setOpen] = useState(false);
  /** What you have selected. Nothing means all of it. */
  const [part, setPart] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** What you tried to share and don't know to be in the room (see drafts.ts). */
  const tried = useRef<Draft['tried']>([]);
  const button = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const canPost = mayPost(room);
  const whole = !part.trim() || part.trim() === e.text.trim();
  const text = (whole ? e.text : part).trim();
  const what = `${labelOf(room, e.author)}’s ${privateKind(e)}`;

  function close() {
    setOpen(false);
    setPart('');
    setError('');
    button.current?.focus();
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!canPost || busy) return;
    setBusy(true);
    const request = requestFor({ text, to: [], tried: tried.current });
    tried.current.push({ text, to: [], request });
    try {
      await api<Entry>(`/api/rooms/${room.id}/share`, { entry: e.seq, text, request });
      tried.current = [];
      onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}`));
      announce('Shared.');
      close();
    } catch (err) {
      setError(notSent(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="share">
      <button type="button" className="small" ref={button} aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        Share…
      </button>
      {open && (
        <form className="confirm" onSubmit={submit}>
          <label>
            Select the part to share. With nothing selected, all of it is shared.
            <textarea
              ref={refuseChanges}
              aria-readonly="true"
              autoFocus
              spellCheck={false}
              rows={Math.min(12, Math.max(3, e.text.split('\n').length))}
              value={e.text}
              onChange={() => {}}
              onSelect={(ev) => setPart(ev.currentTarget.value.slice(ev.currentTarget.selectionStart, ev.currentTarget.selectionEnd))}
            />
          </label>
          <div className="exact-label">
            Everyone in the room gets this from “Mediator, sharing {whole ? '' : 'part of '}
            {what}”:
          </div>
          <pre>{text}</pre>
          <div className="buttons">
            <button type="submit" className="primary" aria-disabled={!canPost || busy} aria-describedby={canPost ? undefined : hintId}>
              Post it
            </button>
            <button type="button" onClick={close}>
              Cancel
            </button>
            {!canPost && (
              <span className="hint" id={hintId}>
                {room.blocked ? 'This room can’t be saved now.' : room.status === 'stopped' ? 'This room has ended.' : 'Pause the room to post.'}
              </span>
            )}
          </div>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
