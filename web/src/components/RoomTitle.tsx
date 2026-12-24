import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { api, errorText } from '../api.ts';
import type { RoomSnapshot } from '../types.ts';

interface Props {
  room: RoomSnapshot;
  heading: RefObject<HTMLHeadingElement | null>;
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

/** The older way to copy, for browsers that refuse the clipboard (the Claude app's browser pane does). */
function copyBySelecting(text: string): boolean {
  const field = document.createElement('textarea');
  field.className = 'sr-only';
  field.value = text;
  document.body.append(field);
  field.select();
  try {
    return document.execCommand('copy');
  } finally {
    field.remove();
  }
}

/** The room's number and name, with the buttons to rename it and to send a session there. */
export function RoomTitle({ room, heading, announce, onUpdate }: Props) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState('');
  const renameButton = useRef<HTMLButtonElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  const editing = draft !== null;
  const request = `Go to geotalk room ${room.number} and continue the discussion.`;

  // When the name field closes, focus goes back to the button that opened it.
  useEffect(() => {
    if (!editing && wasEditing.current) renameButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 6000);
    return () => clearTimeout(timer);
  }, [copied]);

  function close() {
    setDraft(null);
    setError('');
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const renamed = await api<RoomSnapshot>(`/api/rooms/${room.id}/rename`, { title: draft });
      onUpdate(renamed);
      close();
      announce(`Renamed to ${renamed.title}.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    const done = await navigator.clipboard.writeText(request).then(
      () => true,
      () => copyBySelecting(request),
    );
    copyButton.current?.focus(); // the older way moves focus
    if (!done) return setError(`The browser didn't allow copying. The text is: ${request}`);
    setError('');
    setCopied('Copied. Paste it in a Claude Code or Codex session.');
    announce(`Copied: ${request}`);
  }

  return (
    <>
      <div className="title-line">
        <h2 id="room-h" tabIndex={-1} ref={heading}>
          <span className="room-number">Room {room.number}</span> {room.title}
        </h2>
        {!editing && (
          <div className="buttons">
            <button type="button" className="small" ref={renameButton} onClick={() => setDraft(room.title)}>
              Rename
            </button>
            {room.status !== 'stopped' && (
              <button type="button" className="small" ref={copyButton} title={request} onClick={copy}>
                Copy invite
              </button>
            )}
          </div>
        )}
      </div>
      {editing && (
        <form
          className="rename"
          onSubmit={save}
          onKeyDown={(e) => {
            if (e.key === 'Escape') close();
          }}
        >
          <input aria-label="Room name" autoFocus maxLength={100} value={draft} onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value)} />
          <button type="submit" className="primary" aria-disabled={busy}>
            Save
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </form>
      )}
      {copied && <p className="result">{copied}</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
