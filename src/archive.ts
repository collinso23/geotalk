// Read-only view of a log geotalk can't go on with: an older format, or one that
// needs a newer geotalk (see canGoOn in room.ts).
//
// Old logs are evidence: they are never rewritten, and geotalk doesn't continue
// them. This view is deliberately generic, so it keeps working whatever shape
// a past or future format has: any line carrying a `message` or `entry`
// object with text is shown as a message, and every line is available raw.

import { formatOf, LOG_FORMAT, titleFrom, type LoggedEvent } from './room.ts';

export interface ArchivedEntry {
  at: string | null;
  author: string;
  text: string;
  turn?: number;
}

export interface ArchivedLog {
  id: string;
  /** "Room 8". Given by the server (see numbers.ts). */
  number: number | null;
  readOnly: true;
  /** See formatOf; logs written before formats were numbered are format 1. */
  format: number;
  /** Made by a newer geotalk than this one. */
  newer: boolean;
  title: string;
  createdAt: string | null;
  lineCount: number;
  /** Lines that couldn't be read (e.g. cut off by a crash). */
  skipped: number;
  entries: ArchivedEntry[];
  lines: LoggedEvent[];
}

export function readArchive(id: string, events: LoggedEvent[], skipped = 0): ArchivedLog {
  const first = events[0];
  const format = formatOf(events);
  const entries: ArchivedEntry[] = [];
  for (const e of events) {
    const item = (e.entry ?? e.message) as Record<string, unknown> | undefined;
    if (!item || typeof item !== 'object' || typeof item.text !== 'string') continue;
    entries.push({
      at: typeof item.at === 'string' ? item.at : (e.at ?? null),
      author: typeof item.author === 'string' ? item.author : '?',
      text: item.text,
      ...(typeof item.turn === 'number' ? { turn: item.turn } : {}),
    });
  }
  const named = typeof first?.title === 'string' && first.title ? first.title : '';
  return {
    id,
    number: null,
    readOnly: true,
    format,
    newer: format > LOG_FORMAT,
    title: named || (entries[0] ? titleFrom(entries[0].text) : id),
    createdAt: first?.at ?? null,
    lineCount: events.length,
    skipped,
    entries,
    lines: events,
  };
}

/** The archived log as listed alongside live rooms. */
export function archiveSummary(a: ArchivedLog) {
  return {
    id: a.id,
    number: a.number,
    readOnly: true as const,
    format: a.format,
    newer: a.newer,
    title: a.title,
    createdAt: a.createdAt ?? '',
    entryCount: a.entries.length,
    lastAt: a.entries.at(-1)?.at ?? null,
  };
}

export type ArchiveSummary = ReturnType<typeof archiveSummary>;
