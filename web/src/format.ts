import type { Observed } from '../../src/room.ts';
import type { AppState, ParticipantView, RoomSnapshot } from './types.ts';

export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function fmtWhen(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? fmtTime(iso) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export const fmtNum = (n: number) => Number(n).toLocaleString();

export const quoteArg = (a: string) => (a === '' ? '""' : /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

export const letter = (i: number) => (i < 26 ? String.fromCharCode(65 + i) : `#${i + 1}`);

export const OBSERVED: Record<Observed, { short: string; long: string }> = {
  stream: { short: 'full output', long: "Geotalk saw this agent's full output stream for this turn (logged as raw lines)." },
  reply: { short: 'reply only', long: "Geotalk saw only this agent's final reply." },
  post: { short: 'as posted', long: 'Geotalk saw only what was posted.' },
};

export const VIA_TEXT: Record<ParticipantView['via'], string> = {
  page: 'on this page',
  app: 'standalone app',
  geotalk: 'run by geotalk',
  fake: 'fake (no model)',
};

export type SessionState = 'listening' | 'idle' | 'not connected';

/** What a participant's app session is doing now. Two programs can serve one session, so either may be the one waiting. */
export function sessionState(apps: AppState[], p: ParticipantView): SessionState {
  const all = apps.filter((a) => a.app === p.who).flatMap((a) => a.open.flatMap((c) => c.sessions));
  const mine = all.filter((s) => s.link === p.link);
  return mine.some((s) => s.listening) ? 'listening' : mine.length > 0 ? 'idle' : 'not connected';
}

export function labelOf(room: RoomSnapshot, id: string): string {
  return room.participants.find((p) => p.id === id)?.label ?? id;
}

/** A color slot per participant other than you, in join order. */
export function colorOf(room: RoomSnapshot, id: string): string {
  if (id === 'you') return 'mediator';
  const others = room.participants.filter((p) => p.id !== 'you');
  const i = others.findIndex((p) => p.id === id);
  return `c${(i < 0 ? 0 : i) % 6}`;
}
