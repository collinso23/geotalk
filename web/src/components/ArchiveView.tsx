import { Fragment, useEffect, useState } from 'react';
import { fmtTime, fmtWhen } from '../format.ts';
import { newDay } from '../links.ts';
import type { ArchivedLog } from '../types.ts';
import { DayLine } from './EntryItem.tsx';

/** A friendly name for an author in an older log: the old "mediator" is you, single letters were agents. */
function authorLabel(author: string): string {
  if (author === 'mediator' || author === 'you') return 'Mediator';
  return /^[A-Z]$/.test(author) ? `Agent ${author}` : author;
}

/** An older-format log, shown as it was saved. Nothing here can change it. */
export function ArchiveView({ log, runsDir }: { log: ArchivedLog; runsDir: string }) {
  const [showRaw, setShowRaw] = useState(false);
  useEffect(() => setShowRaw(false), [log.id]);
  const authors = [...new Set(log.entries.map((e) => e.author).filter((a) => a !== 'mediator' && a !== 'you'))];

  return (
    <div className="room">
      <div className="log-note">
        <p className="reason">
          <span className="badge readonly">read-only</span>{' '}
          {log.newer ? `This room needs a newer geotalk (log format ${log.format}). This one shows its messages and doesn't continue it.` : `Older log format (${log.format}). Geotalk shows it as it was saved and doesn't continue it.`}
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
          const day = newDay(e.at, log.entries[i - 1]?.at);
          return (
            <Fragment key={i}>
              {day && <DayLine at={day} />}
              <li className={`msg msg-${color}`}>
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
            </Fragment>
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
    </div>
  );
}
