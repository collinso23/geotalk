import { colorOf, fmtNum, fmtTime, labelOf, OBSERVED, quoteArg } from '../format.ts';
import { countHidden } from '../../../src/text.ts';
import { fmtDay, linkTo } from '../links.ts';
import type { Entry, RoomSnapshot } from '../types.ts';

/** The line between two messages from different days. */
export function DayLine({ at }: { at: string }) {
  return (
    <li className="day">
      <time dateTime={at}>{fmtDay(at)}</time>
    </li>
  );
}

/** One message. Its text is shown as text, never as HTML. `linked`: you followed a link to it. */
export function EntryItem({ entry: e, room, linked }: { entry: Entry; room: RoomSnapshot; linked: boolean }) {
  const author = room.participants.find((p) => p.id === e.author);
  const label = labelOf(room, e.author);
  const isReply = e.input !== undefined;
  const hidden = countHidden(e.text);
  const facts: string[] = [];
  if (e.usage && (e.usage.inputTokens || e.usage.outputTokens)) {
    facts.push(`in ${fmtNum(e.usage.inputTokens)} tokens${e.usage.cachedInputTokens ? ` (${fmtNum(e.usage.cachedInputTokens)} cached)` : ''}`);
    facts.push(`out ${fmtNum(e.usage.outputTokens)}`);
    if (e.usage.costUsd) facts.push(`$${e.usage.costUsd.toFixed(4)} at API prices`);
  }
  if (e.durationMs !== undefined) facts.push(`${(e.durationMs / 1000).toFixed(1)} s`);
  if (e.model) facts.push(e.model);

  return (
    <li id={linkTo(room, e.seq).slice(1)} tabIndex={-1} className={`msg msg-${colorOf(room, e.author)}${linked ? ' msg-linked' : ''}${e.visibility === 'private' ? ' msg-private' : ''}${e.notice ? ' msg-notice' : ''}`}>
      <div className="msg-head">
        <a className="number" href={linkTo(room, e.seq)} title="Link to this message">
          <span className="sr-only">Message </span>#{e.seq}
        </a>
        <span className="who">{label}</span>
        {author?.agent && (
          <span className="kind">
            {author.agent.kind}
            {author.agent.model ? ` (${author.agent.model})` : ''}
          </span>
        )}
        {e.to && e.to.length > 0 && (
          <span className={e.to.includes('you') ? 'badge needs-you' : 'kind'}>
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
        {e.visibility === 'private' && <span className="badge private">Private to {label}</span>}
        <span className="badge observed" title={OBSERVED[e.observed]?.long}>
          seen: {OBSERVED[e.observed]?.short ?? e.observed}
        </span>
        {hidden > 0 && (
          <span className="badge hidden-chars" title="This message contains characters you can't see but an agent reads. The log has the exact text.">
            {hidden} hidden character{hidden === 1 ? '' : 's'}
          </span>
        )}
        {e.turn !== undefined && <span className="turn">turn {e.turn}</span>}
        <time className="when" dateTime={e.at}>
          {fmtTime(e.at)}
        </time>
      </div>
      <div className="msg-text">{e.text}</div>
      {isReply && (
        <>
          {facts.length > 0 && <div className="msg-facts">{facts.join(' · ')}</div>}
          {e.tools && <ToolCalls tools={e.tools} />}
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

type ToolActivity = NonNullable<Entry['tools']>;

/**
 * Tool calls seen in the CLI's own output: what actually ran, as opposed to
 * what the agent says ran. Only you see this; other agents get the reply text.
 */
function ToolCalls({ tools }: { tools: ToolActivity }) {
  const had =
    tools.available === undefined ? '' : tools.available.length === 0 ? 'no tools were available' : `tools available: ${tools.available.join(', ')}`;
  if (tools.calls.length === 0) {
    return <div className="msg-tools">Tool calls in the CLI output: none{had ? ` (${had})` : ''}</div>;
  }
  const failed = tools.calls.filter((c) => c.error !== undefined).length;
  return (
    <details className="msg-tools has-calls">
      <summary>
        Tool calls in the CLI output: {tools.calls.map((c) => c.name).join(', ')}
        {failed ? ` (${failed} failed)` : ''}
      </summary>
      <ol>
        {tools.calls.map((c, i) => (
          <li key={i}>
            <strong>{c.name}</strong>
            {c.input === undefined && c.output === undefined && c.error === undefined && <span className="hint"> (no details in the CLI output)</span>}
            {c.input !== undefined && (
              <>
                <div className="exact-label">Input</div>
                <pre>{c.input}</pre>
              </>
            )}
            {c.error !== undefined ? (
              <>
                <div className="exact-label">Failed</div>
                <pre>{c.error}</pre>
              </>
            ) : (
              c.output !== undefined && (
                <>
                  <div className="exact-label">Output</div>
                  <pre>{c.output || '(empty)'}</pre>
                </>
              )
            )}
          </li>
        ))}
      </ol>
      {had && <div className="exact-label">{had[0].toUpperCase() + had.slice(1)}.</div>}
    </details>
  );
}
