// Starts the board: finds the agent CLIs, rebuilds saved rooms, and serves the
// page and routes (src/http.ts) on 127.0.0.1 only.

import { mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { EchoAgent, type Agent, type AgentKind, type AgentResume } from './agents.ts';
import { CLAUDE_ARGS, ClaudeAgent } from './claude.ts';
import { CODEX_ARGS, CodexAgent } from './codex.ts';
import { CODEX_FROM, describeAgents, loadConfig, PROJECT_ROOT } from './config.ts';
import { createBoard } from './http.ts';
import { Installer, mayConnect, runCommand, settingsFiles } from './install.ts';
import { GRACE_MS } from './program.ts';
import type { Participant } from './room.ts';
import { checksLog, Gate, realPrograms } from './talk-check.ts';
import { ROOM_TOOLS } from './tools.ts';

const config = loadConfig();
const agentInfo = describeAgents(config);
const infoOf = (kind: AgentKind) => agentInfo.find((a) => a.kind === kind);
const TALK_ONLY_ARGS: Record<AgentKind, string[]> = { claude: CLAUDE_ARGS, codex: CODEX_ARGS, echo: [] };
/** Geotalk's MCP program: for your own sessions with --as, for the agents geotalk runs with --room. */
const MCP_PROGRAM = join(PROJECT_ROOT, 'src', 'mcp.ts');
/** Where each program is, if it ran. */
const PATHS = Object.fromEntries((['claude', 'codex'] as const).map((kind) => [kind, infoOf(kind)?.version ? infoOf(kind)?.path : null])) as Record<'claude' | 'codex', string | null>;

/** Only versions and models that passed the self-check may run (see talk-check.ts). */
const gate = new Gate(realPrograms({ claude: PATHS.claude ?? undefined, codex: PATHS.codex ?? undefined }, config.runsDir), {
  ...checksLog(config.runsDir),
  // A default model that didn't pass switches the whole agent off, any other only itself.
  onChecked: (kind) => {
    const info = infoOf(kind);
    if (!info) return;
    info.problem = gate.refusal(kind, '');
    info.available = !info.problem;
    for (const m of info.models) m.problem = gate.refusal(kind, m.id);
    board.agentsChanged();
  },
});

/** Each agent runs in its own empty folder, the same one every time: Claude Code files its sessions by working folder. */
const workDir = (roomId: string, participantId: string) => join(config.workRoot, roomId, participantId);

function makeAgent(roomId: string, p: Participant, resume?: AgentResume): Agent {
  const kind = p.agent?.kind;
  if (kind === 'echo') return new EchoAgent();
  if (!kind) throw new Error(`${p.label} is not an agent geotalk runs.`);
  const path = PATHS[kind];
  if (!path) throw new Error(infoOf(kind)?.problem ?? `${kind} was not found on this machine.`);
  const model = p.agent?.model ?? '';
  const cwd = workDir(roomId, p.id);
  mkdirSync(cwd, { recursive: true });
  const toolServer = { command: process.execPath, args: [MCP_PROGRAM, '--room', '--port', String(config.port)] };
  const options = { command: [path], cwd, model, timeoutMs: config.turnTimeoutMs, resume, toolServer };
  return gate.guard(kind === 'claude' ? new ClaudeAgent(options) : new CodexAgent(options), kind, model);
}

const installer = new Installer({
  paths: PATHS,
  port: config.port,
  node: process.execPath,
  script: MCP_PROGRAM,
  ...settingsFiles(),
  run: runCommand,
});

const board = createBoard({
  testBoard: config.testBoard,
  installer: mayConnect(config.testBoard) ? installer : undefined,
  runsDir: config.runsDir,
  pageDir: join(PROJECT_ROOT, 'web', 'dist'),
  agentInfo,
  limits: { defaultTurnLimit: config.defaultTurnLimit },
  talkOnlyArgs: TALK_ONLY_ARGS,
  makeAgent,
  describeAgent: (roomId, participantId, kind) => {
    const info = infoOf(kind);
    return {
      path: info?.path ?? null,
      version: info?.version ?? null,
      talkOnlyArgs: TALK_ONLY_ARGS[kind],
      workDir: workDir(roomId, participantId),
      ...(kind === 'echo' ? {} : { tools: ROOM_TOOLS.map((t) => t.name) }),
    };
  },
});

const loaded = board.loadSaved();
const server: Server = createServer(board.handler);

server.listen(config.port, '127.0.0.1', () => {
  board.setPort((server.address() as AddressInfo).port);
  console.log(`GeoTalk ${config.testBoard ? 'test board' : 'board'}: http://127.0.0.1:${config.port}`);
  for (const a of agentInfo.filter((x) => x.kind !== 'echo')) {
    const from = a.from ? `, from ${a.from}` : '';
    console.log(`  ${a.label}: ${a.available ? `${a.version} (${a.path}${from})` : a.path ? `did not run (${a.path}${from})` : 'not found'}`);
    if (a.warning) console.warn(`    ${a.warning}`);
    if (a.kind !== 'codex') continue;
    if (a.available) console.log(`    Models: ${a.models.length ? a.models.map((m) => m.id).join(', ') : 'none listed (codex debug models failed); type a name under Other'}`);
    // The other copies the search found, so an old build left behind is easy to spot.
    for (const c of config.codexSearch.candidates.filter((x) => x !== config.codexSearch.chosen)) {
      console.log(`    Not used: ${c.version ?? 'did not run'} (${c.path}, from ${CODEX_FROM[c.source]})`);
    }
  }
  console.log(`  Logs: ${config.runsDir} (${loaded.rooms} room(s) rebuilt, ${loaded.archived} older-format log(s) shown read-only)`);
  for (const note of loaded.notes) console.warn(`  ${note}`);
  // Now rather than before the first turn, which would have to wait for it.
  for (const kind of ['claude', 'codex'] as const) {
    if (PATHS[kind]) void gate.ready(kind, ['', ...(infoOf(kind)?.models ?? []).map((m) => m.id)]).catch((err: Error) => console.warn(`  ${err.message}`));
  }
});

let stopping = false;
/** Normally takes a moment. The limit is for a program that can't be ended, and leaves time to log that. */
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  server.close();
  setTimeout(() => process.exit(0), GRACE_MS + 1_000).unref();
  void Promise.all([gate.stop(), board.shutdown()]).then(() => process.exit(0));
}
// Ctrl+C, a request to end, and on Windows closing the window and Ctrl+Break. After
// anything else, such as a power cut, the next start keeps the apps switched off.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, shutdown);
