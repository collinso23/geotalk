// Links to a message, such as #room-23-message-12, and the days shown between messages.

export interface MessageLink {
  /** A room's number, or its id if it has none. */
  room: string;
  message: number;
}

export const linkTo = (room: { id: string; number: number | null }, message: number): string => `#room-${room.number ?? room.id}-message-${message}`;

export function readLink(hash: string): MessageLink | null {
  const found = hash.match(/^#room-([\w-]+)-message-([1-9]\d{0,8})$/);
  return found && { room: found[1], message: Number(found[2]) };
}

/** The room a link means, among those there are. */
export const roomOf = <R extends { id: string; number: number | null }>(link: MessageLink, rooms: R[]): R | undefined =>
  rooms.find((r) => r.number !== null && String(r.number) === link.room) ?? rooms.find((r) => r.id === link.room);

/** `at`, if it is on another day than the message before it, on this computer's clock. */
export function newDay(at: string | null, before: string | null | undefined): string | null {
  if (!at) return null;
  return before && new Date(before).toDateString() === new Date(at).toDateString() ? null : at;
}

export const fmtDay = (at: string): string => new Date(at).toLocaleDateString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
