// What you are writing in a room, before it is a post. Each room has its own draft.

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
