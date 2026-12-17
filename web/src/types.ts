// The page uses the server's own types, so both sides agree on every shape.
import type { ArchivedLog, ArchivedEntry, ArchiveSummary } from '../../src/archive.ts';
import type { RoomSnapshot, RoomSummary } from '../../src/board.ts';
import type { AgentInfo } from '../../src/config.ts';
import type { Entry, Participant } from '../../src/room.ts';

export type { AgentInfo, ArchivedEntry, ArchivedLog, ArchiveSummary, Entry, Participant, RoomSnapshot, RoomSummary };

export type Summary = RoomSummary | ArchiveSummary;
export type View = RoomSnapshot | ArchivedLog;
export type ParticipantView = RoomSnapshot['participants'][number];

export interface Boot {
  agents: AgentInfo[];
  limits: { defaultTurnLimit: number; maxTurnLimit: number };
  runsDir: string;
}

export const YOU = 'you';
