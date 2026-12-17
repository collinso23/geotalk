// Append-only conversation log: one JSON object per line. Lines are only ever
// added, never rewritten, so the file is the record of what happened in order.

import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { EventLog, LoggedEvent } from './board.ts';

export class JsonlLog implements EventLog {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
    mkdirSync(dirname(file), { recursive: true });
  }

  write(type: string, data: Record<string, unknown>): void {
    appendFileSync(this.file, JSON.stringify({ at: new Date().toISOString(), type, ...data }) + '\n', 'utf8');
  }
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
