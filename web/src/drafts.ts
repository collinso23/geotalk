// What you are writing in a room, before it is a post. Each room has its own
// draft, and so has each private entry you share something from.

import { api, errorText } from './api.ts';
import type { RoomSnapshot } from './types.ts';

/** What gets posted. */
export interface Message {
  text: string;
  /** Who it is for (participant ids); nobody means everyone. */
  to: string[];
}

export interface Draft extends Message {
  /** What you tried to send and don't know to be in the room, each with the id it was sent with. */
  tried: (Message & { request: string })[];
}

export const newDraft = (): Draft => ({ text: '', to: [], tried: [] });

const people = (m: Message) => [...m.to].sort().join();
const same = (a: Message, b: Message) => a.text.trim() === b.text.trim() && people(a) === people(b);

/** The id to send a draft with: the one from before if just this was tried already, so it can't be posted twice. */
export const requestFor = (draft: Draft): string => draft.tried.find((t) => same(t, draft))?.request ?? crypto.randomUUID();

/**
 * What is left once `sent` is in the room. The next one is for everyone again,
 * so nobody is left out by accident. What you wrote or ticked while it was being
 * sent stays.
 */
export function afterSending(now: Draft, sent: Message): Draft {
  if (same(now, sent)) return newDraft();
  return {
    text: now.text.startsWith(sent.text) ? now.text.slice(sent.text.length).trimStart() : now.text,
    to: people(now) === people(sent) ? [] : now.to,
    tried: [],
  };
}

export type KeptDraft = Draft & { sending: boolean; error: string };

/** Why a post failed. fetch throws a TypeError when no answer came, and then the post may be there all the same. */
const notSent = (err: unknown): string =>
  err instanceof TypeError ? 'No answer from geotalk. Is it running? You can send again: it won’t be posted twice.' : errorText(err);

/**
 * Your drafts. The page keeps them above the rooms, so they stay when you open
 * something else, and a send goes on. Everywhere here, `note` is the number of a
 * private entry: then it is about what you share from that one, and otherwise
 * about the room's next post.
 */
export class Drafts {
  private readonly kept = new Map<string, KeptDraft>();
  private readonly onChange: () => void;
  private readonly onRoom: (room: RoomSnapshot) => void;

  constructor(onChange: () => void, onRoom: (room: RoomSnapshot) => void) {
    this.onChange = onChange;
    this.onRoom = onRoom;
  }

  of(room: string, note?: number): KeptDraft {
    return this.kept.get(`${room} ${note}`) ?? { ...newDraft(), sending: false, error: '' };
  }

  change(room: string, change: Partial<Message>, note?: number): void {
    this.put(room, note, { ...change, error: '' });
  }

  /** Sends a draft, just as it is, one at a time. Resolves to whether it is known to be in the room. */
  async send(room: string, note?: number): Promise<boolean> {
    const draft = this.of(room, note);
    if (draft.sending || !draft.text.trim()) return false;
    const { text, to } = draft;
    const request = requestFor(draft);
    this.put(room, note, { tried: [...draft.tried, { text, to, request }], sending: true, error: '' });
    try {
      if (note === undefined) await api(`/api/rooms/${room}/post`, { as: 'you', text, request, to: to.length > 0 ? to : undefined });
      else await api(`/api/rooms/${room}/share`, { entry: note, text, request });
    } catch (err) {
      this.put(room, note, { sending: false, error: notSent(err) });
      return false;
    }
    this.put(room, note, { ...afterSending(this.of(room, note), draft), sending: false });
    // The live updates bring it too; this only makes sure. If it fails, the post is there all the same.
    void api<RoomSnapshot>(`/api/rooms/${room}`).then(this.onRoom, () => {});
    return true;
  }

  private put(room: string, note: number | undefined, change: Partial<KeptDraft>): void {
    this.kept.set(`${room} ${note}`, { ...this.of(room, note), ...change });
    this.onChange();
  }
}
