// The page uses the server's own types, so both sides agree on every shape.
import type { Piece, ToolCall } from '../../src/agents.ts';
import type { ArchivedLog, ArchivedEntry, ArchiveSummary } from '../../src/archive.ts';
import type { LivePieces, RoomSnapshot, RoomSummary } from '../../src/board.ts';
import type { AgentInfo } from '../../src/config.ts';
import type { AppState, KnownSession, LogProblem } from '../../src/http.ts';
import type { Preview, Setup, Target } from '../../src/install.ts';
import type { Entry, Participant } from '../../src/room.ts';

export type { AgentInfo, AppState, ArchivedEntry, ArchivedLog, ArchiveSummary, Entry, KnownSession, LivePieces, LogProblem, Participant, Piece, Preview, RoomSnapshot, RoomSummary, Setup, Target, ToolCall };

export type Summary = RoomSummary | ArchiveSummary;
export type View = RoomSnapshot | ArchivedLog;
export type ParticipantView = RoomSnapshot['participants'][number];

export interface Boot {
  testBoard: boolean;
  agents: AgentInfo[];
  limits: { defaultTurnLimit: number };
  runsDir: string;
}

export const YOU = 'you';
