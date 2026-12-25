import { useCallback, useRef, useState } from 'react';
import { api, errorText } from './api.ts';
import { afterSending, newDraft, requestFor, type Draft, type Message } from './drafts.ts';
import type { Entry, RoomSnapshot } from './types.ts';

export type RoomDraft = Draft & { sending: boolean; error: string };

/** Why a post failed. fetch throws a TypeError when no answer came, and then the post may be there all the same. */
export const notSent = (err: unknown): string =>
  err instanceof TypeError ? 'No answer from geotalk. Is it running? You can send again: it won’t be posted twice.' : errorText(err);

export interface Drafts {
  of: (room: string) => RoomDraft;
  change: (room: string, change: Partial<Message>) => void;
  /** Posts a room's draft, just as it is. One at a time per room. */
  send: (room: string) => Promise<void>;
}

/** Your drafts, one per room. They live above the rooms, so they stay when you open something else, and a send goes on. */
export function useDrafts(onUpdate: (room: RoomSnapshot) => void): Drafts {
  const [drafts, setDrafts] = useState<Record<string, RoomDraft>>({});
  const latest = useRef(drafts);
  const sending = useRef(new Set<string>());

  const put = useCallback((room: string, next: RoomDraft) => {
    latest.current = { ...latest.current, [room]: next };
    setDrafts(latest.current);
  }, []);

  const of = useCallback((room: string) => latest.current[room] ?? { ...newDraft(), sending: false, error: '' }, []);

  const change = useCallback<Drafts['change']>((room, c) => put(room, { ...of(room), ...c, error: '' }), [of, put]);

  const send = useCallback<Drafts['send']>(
    async (room) => {
      const draft = of(room);
      if (sending.current.has(room) || !draft.text.trim()) return;
      sending.current.add(room);
      const { text, to } = draft;
      const request = requestFor(draft);
      put(room, { ...draft, tried: [...draft.tried, { text, to, request }], sending: true, error: '' });
      try {
        await api<Entry>(`/api/rooms/${room}/post`, { as: 'you', text, request, to: to.length > 0 ? to : undefined });
        put(room, { ...afterSending(of(room), draft), sending: false, error: '' });
      } catch (err) {
        put(room, { ...of(room), sending: false, error: notSent(err) });
        return;
      } finally {
        sending.current.delete(room);
      }
      // The live updates bring it too; this only makes sure.
      await api<RoomSnapshot>(`/api/rooms/${room}`).then(onUpdate, () => {});
    },
    [of, put, onUpdate],
  );

  return { of, change, send };
}
