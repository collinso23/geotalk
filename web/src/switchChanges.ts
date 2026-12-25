import { api, errorText } from './api.ts';
import type { RoomSnapshot } from './types.ts';

/** Your switch for file changes in a room, wherever its button is. Returns what went wrong, or nothing. */
export async function switchChanges(room: RoomSnapshot, on: boolean, announce: (text: string) => void, onUpdate: (room: RoomSnapshot) => void): Promise<string> {
  try {
    onUpdate(await api<RoomSnapshot>(`/api/rooms/${room.id}/approve-changes`, { on }));
    announce(`File changes ${on ? 'on' : 'off'}. The room’s sessions get a notice.`);
    return '';
  } catch (err) {
    return errorText(err);
  }
}
