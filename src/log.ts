// Append-only conversation log: one JSON object per line. Lines are only ever
// added, never rewritten, so the file is the record of what happened in order.

import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { EventLog } from './board.ts';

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
