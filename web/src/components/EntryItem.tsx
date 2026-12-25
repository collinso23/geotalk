import { colorOf, fmtTime, labelOf, OBSERVED, quoteArg, turnFacts } from '../format.ts';
import { privateKind } from '../../../src/room.ts';
import { countHidden } from '../../../src/text.ts';
import { YOU, type Entry, type RoomSnapshot } from '../types.ts';
import { ShareNote } from './ShareNote.tsx';
import { ToolCalls } from './ToolCalls.tsx';

interface Props {
  entry: Entry;
  room: RoomSnapshot;
  announce: (text: string) => void;
  onUpdate: (room: RoomSnapshot) => void;
}

/**
 * One message. Its text is shown as text, never as HTML. A private one is folded
 * to a line: you can read it, but it isn't part of what the room says.
 */
export function EntryItem({ entry: e, room, announce, onUpdate }: Props) {
  const isPrivate = e.visibility === 'private';
  const body = (
    <>
      {e.cut !== undefined && <p className="cut">Cut off: {e.cut}</p>}
      {e.text.trim() ? <div className="msg-text">{e.text}</div> : <p className="hint">No text.</p>}
      {e.input !== undefined && <TurnRecord entry={e} />}
      {isPrivate && e.author !== YOU && e.text.trim() && <ShareNote room={room} entry={e} announce={announce} onUpdate={onUpdate} />}
    </>
  );
  return (
    <li className={`msg msg-${colorOf(room, e.author)}${isPrivate ? ' msg-private' : ''}${e.notice ? ' msg-notice' : ''}`}>
      {isPrivate ? (
        <details>
          <summary className="msg-head">
            <Head entry={e} room={room} />
          </summary>
          {body}
        </details>
      ) : (
        <>
          <div className="msg-head">
            <Head entry={e} room={room} />
          </div>
          {body}
        </>
      )}
    </li>
  );
}

function Head({ entry: e, room }: Pick<Props, 'entry' | 'room'>) {
  const author = room.participants.find((p) => p.id === e.author);
  const isPrivate = e.visibility === 'private';
  const hidden = countHidden(e.text);
  return (
    <>
      <span className="who">{labelOf(room, e.author)}</span>
      {author?.agent && !isPrivate && (
        <span className="kind">
          {author.agent.kind}
          {author.agent.model ? ` (${author.agent.model})` : ''}
        </span>
      )}
      {e.to && e.to.length > 0 && (
        <span className={e.to.includes(YOU) ? 'badge needs-you' : 'kind'}>
          <span className="sr-only">for </span>
          <span aria-hidden="true">→ </span>
          {e.to.map((id) => labelOf(room, id)).join(', ')}
        </span>
      )}
      {e.notice && (
        <span className="badge" title={e.to ? 'Geotalk wrote this when you removed someone or let them back in. It wakes nobody.' : 'Geotalk wrote this when you used the switch. It wakes every session.'}>
          {e.to ? 'quiet notice' : 'notice to sessions'}
        </span>
      )}
      {e.shares && (
        <span className="badge" title={`The whole of it is #${e.shares.seq}. Only you can open that.`}>
          sharing {e.shares.what}
        </span>
      )}
      {isPrivate ? (
        <>
          <span className="badge private">{e.input === undefined ? 'private note' : privateKind(e)}</span>
          <span className="start">{e.cut ?? (e.text.trim() || 'No text.')}</span>
        </>
      ) : (
        <span className="badge observed" title={OBSERVED[e.observed]?.long}>
          seen: {OBSERVED[e.observed]?.short ?? e.observed}
        </span>
      )}
      {hidden > 0 && (
        <span className="badge hidden-chars" title="This message contains characters you can't see but an agent reads. The log has the exact text.">
          {hidden} hidden character{hidden === 1 ? '' : 's'}
        </span>
      )}
      {e.turn !== undefined && <span className="turn">turn {e.turn}</span>}
      <span className="when">
        <span title="Agents use this number to point at a message.">#{e.seq}</span> <time dateTime={e.at}>{fmtTime(e.at)}</time>
      </span>
    </>
  );
}

/** What geotalk saw of the turn that this entry ends. For you only: other agents get the text, if it was posted. */
function TurnRecord({ entry: e }: { entry: Entry }) {
  const facts = turnFacts(e);
  return (
    <>
      {facts.length > 0 && <div className="msg-facts">{facts.join(' · ')}</div>}
      {e.tools && <ToolCalls tools={e.tools} />}
      {e.thinking && e.thinking.length > 0 && (
        <details className="exact">
          <summary>Thinking (partial)</summary>
          <div className="msg-text thinking">{e.thinking.join('\n\n')}</div>
        </details>
      )}
      <details className="exact">
        <summary>Exact input sent</summary>
        <pre>{e.input}</pre>
        {e.argv && e.argv.length > 0 && (
          <>
            <div className="exact-label">Command arguments (the input above goes in on stdin)</div>
            <pre className="argv">{e.argv.map(quoteArg).join(' ')}</pre>
          </>
        )}
      </details>
    </>
  );
}
