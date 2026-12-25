// Append-only conversation log: one JSON object per line. Lines are only ever
// added, never rewritten, so the file is the record of what happened in order.

import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname } from 'node:path';
import type { EventLog, LoggedEvent } from './board.ts';

/** Something couldn't be saved, so it doesn't count. `detail` is for you only: it can name files and folders. */
export class SaveError extends Error {
  readonly detail: string;
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = 'SaveError';
    this.detail = cause instanceof SaveError ? cause.detail : cause instanceof Error ? cause.message : String(cause);
  }
}

/** Adds text to the end of a file. Tests put one here that fails. */
export type Append = (file: string, text: string) => void;
const append: Append = (file, text) => appendFileSync(file, text, 'utf8');

export class JsonlLog implements EventLog {
  readonly file: string;
  private readonly append: Append;
  /** The file is known to end with a whole line. Not at first, nor after a write that failed: part of it may be there. */
  private whole = false;

  constructor(file: string, add: Append = append) {
    this.file = file;
    this.append = add;
  }

  /** Throws a SaveError if the line can't be written. */
  write(type: string, data: Record<string, unknown>): void {
    const line = JSON.stringify({ at: new Date().toISOString(), type, ...data }) + '\n';
    try {
      if (!this.whole) this.finishLastLine();
      this.whole = false;
      this.append(this.file, line);
      this.whole = true;
    } catch (err) {
      throw new SaveError("Geotalk couldn't save this, so it doesn't count.", err);
    }
  }

  /**
   * Gives a last line without a line break its line break, so the next line
   * isn't joined to it and lost. What is there stays as it is, byte for byte. If
   * the line was cut off, a line of its own says so.
   */
  private finishLastLine(): void {
    if (!existsSync(this.file)) {
      mkdirSync(dirname(this.file), { recursive: true });
      return;
    }
    const last = lastLine(this.file);
    if (last.length === 0) return;
    const note = { at: new Date().toISOString(), type: 'log.recovered', cutOffBytes: last.length };
    this.append(this.file, isEvent(last) ? '\n' : `\n${JSON.stringify(note)}\n`);
  }
}

/** The bytes after the last line break. Read from the end, because a log can be long. */
function lastLine(file: string): Buffer {
  const fd = openSync(file, 'r');
  try {
    const parts: Buffer[] = [];
    for (let end = fstatSync(fd).size; end > 0; ) {
      const part = Buffer.alloc(Math.min(65_536, end));
      const got = readSync(fd, part, 0, part.length, end - part.length);
      if (got !== part.length) throw new Error('The end of the log could not be read.');
      const at = part.lastIndexOf(0x0a);
      parts.unshift(part.subarray(at + 1));
      if (at >= 0) break;
      end -= part.length;
    }
    return Buffer.concat(parts);
  } finally {
    closeSync(fd);
  }
}

/** Whether these bytes are a whole event. A line can be cut off in the middle of a character, so they must be valid UTF-8 too. */
function isEvent(bytes: Buffer): boolean {
  try {
    return typeof JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))?.type === 'string';
  } catch {
    return false;
  }
}

/**
 * A log that isn't a room's (see runs/board). The file is created, with a first
 * line naming its format, when there is something to write.
 */
export function openLog(file: string, created: string, add?: Append): { log: EventLog; events: LoggedEvent[] } {
  const exists = existsSync(file);
  const inner = new JsonlLog(file, add);
  let started = exists;
  const log: EventLog = {
    write(type, data) {
      if (!started) inner.write(created, { format: 1 });
      started = true;
      inner.write(type, data);
    },
  };
  return { log, events: exists ? readLog(file).events : [] };
}

/** Reads a log back. Lines that don't parse (e.g. cut off by a crash) are skipped and counted. */
export function readLog(file: string): { events: LoggedEvent[]; skipped: number } {
  const events: LoggedEvent[] = [];
  let skipped = 0;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const value = JSON.parse(line);
      if (value && typeof value === 'object' && typeof value.type === 'string') events.push(value);
      else skipped += 1;
    } catch {
      skipped += 1;
    }
  }
  return { events, skipped };
}
