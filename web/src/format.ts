import { useEffect, useState } from 'react';
import type { Observed } from '../../src/room.ts';
import { isVisible } from '../../src/room.ts';
import { doing, type Doing } from '../../src/tools.ts';
import type { AppState, Entry, KnownSession, ParticipantView, RoomSnapshot } from './types.ts';

export const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function fmtWhen(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? fmtTime(iso) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export const fmtNum = (n: number) => Number(n).toLocaleString();

/** What a turn took, from the entry that ends it. */
export function turnFacts({ usage: u, cut, durationMs, model }: Entry): string[] {
  return [
    ...(u && (u.inputTokens || u.outputTokens)
      ? [
          `in ${fmtNum(u.inputTokens)} tokens${u.cachedInputTokens ? ` (${fmtNum(u.cachedInputTokens)} cached)` : ''}`,
          `out ${fmtNum(u.outputTokens)}${u.thinkingTokens ? ` (${fmtNum(u.thinkingTokens)} thinking)` : ''}`,
          ...(u.costUsd ? [`$${u.costUsd.toFixed(4)} at API prices`] : []),
        ]
      : cut !== undefined
        ? ['tokens unknown']
        : []),
    ...(durationMs === undefined ? [] : [`${(durationMs / 1000).toFixed(1)} s`]),
    ...(model ? [model] : []),
  ];
}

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

/** The time, kept up to date: a session goes from busy to away with nothing else happening. */
export function useNow(everyMs = 5_000): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** The app session that has a participant's place. */
export const sessionOf = (apps: AppState[], p: ParticipantView): KnownSession | undefined =>
  p.link === undefined ? undefined : apps.find((a) => a.app === p.who)?.sessions.find((s) => s.link === p.link);

/** What a session is doing now, in the words agents get too. */
export function sessionDoing(s: KnownSession | undefined, now: number): Doing {
  if (!s) return 'away';
  // The clock ticks every few seconds, so a use can be a little newer than it.
  return doing(s.connected, { listening: s.listening, ...(s.lastUsedAt ? { idleMs: Math.max(0, now - Date.parse(s.lastUsedAt)) } : {}) });
}

/** Those in the room now, as the agents see them: not the ones you removed, nor places their session left, nor sessions only looking in. */
export const membersOf = (room: RoomSnapshot): ParticipantView[] => room.participants.filter(isVisible);

export function labelOf(room: RoomSnapshot, id: string): string {
  return room.participants.find((p) => p.id === id)?.label ?? id;
}

/** A color slot per participant other than you, in join order. */
export function colorOf(room: RoomSnapshot, id: string): string {
  if (id === 'you') return 'mediator';
  const others = room.participants.filter((p) => p.id !== 'you' && !p.temp); // temps come and go; the colors stay
  const i = others.findIndex((p) => p.id === id);
  return `c${(i < 0 ? 0 : i) % 6}`;
}
