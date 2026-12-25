import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { BLOCKED_NOTE, privateKind } from '../../../src/room.ts';
import type { Drafts } from '../drafts.ts';
import { labelOf } from '../format.ts';
import type { Entry, RoomSnapshot } from '../types.ts';
import { mayPost } from './PostBox.tsx';

interface Props {
  room: RoomSnapshot;
  entry: Entry;
  drafts: Drafts;
  announce: (text: string) => void;
}

/** Posts a part of a private entry, or all of it, in your name. You see what goes out before you post it. */
export function ShareNote({ room, entry: e, drafts, announce }: Props) {
  const [open, setOpen] = useState(false);
  /** Its text is what you have selected. Nothing means all of it. */
  const draft = drafts.of(room.id, e.seq);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const canPost = mayPost(room);
  const whole = !draft.text.trim() || draft.text.trim() === e.text.trim();
  const text = (whole ? e.text : draft.text).trim();
  const what = `${labelOf(room, e.author)}’s ${privateKind(e)}`;

  useLayoutEffect(() => {
    const node = field.current;
    if (!node) return;
    // The keyboard can't select in a read-only field, so this one is an ordinary field that refuses every change.
    const refuse = (ev: Event) => ev.preventDefault();
    node.addEventListener('beforeinput', refuse);
    // What you had selected when you left the room is selected again.
    const at = draft.text ? node.value.indexOf(draft.text) : -1;
    if (at >= 0) node.setSelectionRange(at, at + draft.text.length);
    return () => node.removeEventListener('beforeinput', refuse);
  }, [open]);

  function close() {
    const inside = box.current?.contains(document.activeElement);
    setOpen(false);
    drafts.change(room.id, { text: '' }, e.seq);
    if (inside) button.current?.focus();
  }

  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!canPost || draft.sending) return;
    drafts.change(room.id, { text }, e.seq);
    if (!(await drafts.send(room.id, e.seq))) return;
    announce('Shared.');
    if (box.current) close(); // unless you have opened something else meanwhile
  }

  return (
    <div className="share" ref={box}>
      <button type="button" className="small" ref={button} aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        Share…
      </button>
      {open && (
        <form className="confirm" onSubmit={submit}>
          <label>
            Select the part to share. With nothing selected, all of it is shared.
            <textarea
              ref={field}
              aria-readonly="true"
              autoFocus
              spellCheck={false}
              rows={Math.min(12, Math.max(3, e.text.split('\n').length))}
              value={e.text}
              onChange={() => {}}
              onSelect={({ currentTarget: t }) => {
                const part = t.value.slice(t.selectionStart, t.selectionEnd);
                if (part !== draft.text) drafts.change(room.id, { text: part }, e.seq);
              }}
            />
          </label>
          <div className="exact-label">
            Everyone in the room gets this from “Mediator, sharing {whole ? '' : 'part of '}
            {what}”:
          </div>
          <pre>{text}</pre>
          <p className="hint">They are told that these aren’t your words and approve nothing. To approve what the note asks for, write that yourself.</p>
          <div className="buttons">
            <button type="submit" className="primary" aria-disabled={!canPost || draft.sending} aria-describedby={canPost ? undefined : hintId}>
              {draft.sending ? 'Posting…' : 'Post it'}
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
          {draft.error && draft.error !== BLOCKED_NOTE && (
            <p className="error" role="alert">
              {draft.error}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
