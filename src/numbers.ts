// Room numbers: "Room 8" on the page and in the tools. They are kept in one
// small append-only log of their own, so no room's log is touched for them and
// a number is never used twice, even if a room's log is deleted.

import { existsSync } from 'node:fs';
import { openLog, readLog, type Append } from './log.ts';
import { SaveError, type EventLog, type LoggedEvent } from './room.ts';

export class RoomNumbers {
  private readonly file: string;
  private readonly byRoom = new Map<string, number>();
  private last = 0;
  private readonly log: EventLog;
  /** A write failed. The line may be in the file all the same, so what it says is read again first. */
  private unsure = false;

  constructor(file: string, add?: Append) {
    this.file = file;
    const { log, events } = openLog(file, 'rooms.created', add);
    this.log = log;
    this.take(events);
  }

  private take(events: LoggedEvent[]): void {
    for (const e of events) {
      if (e.type !== 'room.numbered' || typeof e.room !== 'string' || !Number.isSafeInteger(e.number)) continue;
      this.byRoom.set(e.room, e.number);
      this.last = Math.max(this.last, e.number);
    }
  }

  /** The room's number. A room without one gets the next, which counts only once it is saved. */
  of(room: string): number {
    try {
      if (this.unsure && existsSync(this.file)) this.take(readLog(this.file).events);
      this.unsure = false;
      const known = this.byRoom.get(room);
      if (known !== undefined) return known;
      const next = this.last + 1;
      this.unsure = true;
      this.log.write('room.numbered', { room, number: next });
      this.unsure = false;
      this.last = next;
      this.byRoom.set(room, next);
      return next;
    } catch (err) {
      throw new SaveError("Geotalk couldn't save a number for this room.", err);
    }
  }
}
