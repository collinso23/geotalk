import { colorOf, fmtNum, fmtTime, labelOf, OBSERVED, quoteArg } from '../format.ts';
import type { Entry, RoomSnapshot } from '../types.ts';

/** One message. Its text is shown as text, never as HTML. */
export function EntryItem({ entry: e, room }: { entry: Entry; room: RoomSnapshot }) {
  const author = room.participants.find((p) => p.id === e.author);
  const label = labelOf(room, e.author);
  const isReply = e.input !== undefined;
  const facts: string[] = [];
  if (e.usage && (e.usage.inputTokens || e.usage.outputTokens)) {
    facts.push(`in ${fmtNum(e.usage.inputTokens)} tokens${e.usage.cachedInputTokens ? ` (${fmtNum(e.usage.cachedInputTokens)} cached)` : ''}`);
    facts.push(`out ${fmtNum(e.usage.outputTokens)}`);
    if (e.usage.costUsd) facts.push(`$${e.usage.costUsd.toFixed(4)} at API prices`);
  }
  if (e.durationMs !== undefined) facts.push(`${(e.durationMs / 1000).toFixed(1)} s`);
  if (e.model) facts.push(e.model);

  return (
    <li className={`msg msg-${colorOf(room, e.author)}${e.visibility === 'private' ? ' msg-private' : ''}`}>
      <div className="msg-head">
        <span className="who">{label}</span>
        {author?.agent && (
          <span className="kind">
            {author.agent.kind}
            {author.agent.model ? ` (${author.agent.model})` : ''}
          </span>
        )}
        {e.visibility === 'private' && <span className="badge private">Private to {label}</span>}
        <span className="badge observed" title={OBSERVED[e.observed]?.long}>
          seen: {OBSERVED[e.observed]?.short ?? e.observed}
        </span>
        {e.turn !== undefined && <span className="turn">turn {e.turn}</span>}
        <time className="when" dateTime={e.at}>
          {fmtTime(e.at)}
        </time>
      </div>
      <div className="msg-text">{e.text}</div>
      {isReply && (
        <>
          {facts.length > 0 && <div className="msg-facts">{facts.join(' · ')}</div>}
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
      )}
    </li>
  );
}
