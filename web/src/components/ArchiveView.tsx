import { useEffect, useRef, useState } from 'react';
import { fmtTime, fmtWhen } from '../format.ts';
import type { ArchivedLog } from '../types.ts';

/** A friendly name for an author in an older log: the old "mediator" is you, single letters were agents. */
function authorLabel(author: string): string {
  if (author === 'mediator' || author === 'you') return 'Mediator';
  return /^[A-Z]$/.test(author) ? `Agent ${author}` : author;
}

/** An older-format log, shown as it was saved. Nothing here can change it. */
export function ArchiveView({ log, runsDir }: { log: ArchivedLog; runsDir: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [showRaw, setShowRaw] = useState(false);
  useEffect(() => heading.current?.focus({ preventScroll: true }), [log.id]);
  useEffect(() => setShowRaw(false), [log.id]);
  const authors = [...new Set(log.entries.map((e) => e.author).filter((a) => a !== 'mediator' && a !== 'you'))];

  return (
    <article className="room" aria-labelledby="archive-h">
      <div className="controls">
        <h2 id="archive-h" tabIndex={-1} ref={heading}>
          <span className="room-number">Room {log.number}</span> {log.title}
        </h2>
        <p className="reason">
          <span className="badge readonly">read-only</span> Older log format ({log.format}). Geotalk shows it as it was saved and doesn't continue it.
        </p>
        <p className="hint">
          Log: {runsDir}\{log.id}.jsonl{log.createdAt ? ` · created ${fmtWhen(log.createdAt)}` : ''} · {log.lineCount} lines
          {log.skipped ? ` · ${log.skipped} unreadable line(s) skipped` : ''}
        </p>
      </div>

      <h3 className="sr-only">Messages</h3>
      <ol className="messages">
        {log.entries.map((e, i) => {
          const color = e.author === 'mediator' || e.author === 'you' ? 'mediator' : `c${authors.indexOf(e.author) % 6}`;
          return (
            <li key={i} className={`msg msg-${color}`}>
              <div className="msg-head">
                <span className="who">{authorLabel(e.author)}</span>
                {e.turn !== undefined && <span className="turn">turn {e.turn}</span>}
                {e.at && (
                  <time className="when" dateTime={e.at}>
                    {fmtTime(e.at)}
                  </time>
                )}
              </div>
              <div className="msg-text">{e.text}</div>
            </li>
          );
        })}
      </ol>

      <details className="panel raw" onToggle={(e) => setShowRaw(e.currentTarget.open)}>
        <summary>Show raw log lines ({log.lines.length})</summary>
        {showRaw && (
          <ol className="raw-lines">
            {log.lines.map((line, i) => (
              <li key={i}>
                <pre>{JSON.stringify(line, null, 2)}</pre>
              </li>
            ))}
          </ol>
        )}
      </details>
    </article>
  );
}
