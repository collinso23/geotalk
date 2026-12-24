// Room numbers: "Room 8" on the page and in the tools. They are kept in one
// small append-only log of their own, so no room's log is touched for them and
// a number is never used twice, even if a room's log is deleted.

import { openLog } from './log.ts';
import type { EventLog } from './room.ts';

export class RoomNumbers {
  private readonly byRoom = new Map<string, number>();
  private last = 0;
  private readonly log: EventLog;

  constructor(file: string) {
    const { log, events } = openLog(file, 'rooms.created');
    this.log = log;
    for (const e of events) {
      if (e.type !== 'room.numbered' || typeof e.room !== 'string' || !Number.isSafeInteger(e.number)) continue;
      this.byRoom.set(e.room, e.number);
      this.last = Math.max(this.last, e.number);
    }
  }

  /** The room's number. A room without one gets the next. */
  of(room: string): number {
    const known = this.byRoom.get(room);
    if (known !== undefined) return known;
    this.last += 1;
    this.byRoom.set(room, this.last);
    this.log.write('room.numbered', { room, number: this.last });
    return this.last;
  }
}
