// Starts the board: finds the agent CLIs, rebuilds saved rooms, and serves the
// page and routes (src/http.ts) on 127.0.0.1 only.

import { mkdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { CLAUDE_TALK_ONLY_ARGS, CODEX_TALK_ONLY_ARGS, ClaudeAgent, CodexAgent, EchoAgent, type Agent, type AgentKind, type AgentResume } from './agents.ts';
import { CODEX_FROM, describeAgents, loadConfig, PROJECT_ROOT } from './config.ts';
import { createBoard } from './http.ts';
import { Installer, mayConnect, runCommand, settingsFiles } from './install.ts';
import type { Participant } from './room.ts';

const config = loadConfig();
const agentInfo = describeAgents(config);
const TALK_ONLY_ARGS: Record<AgentKind, string[]> = { claude: CLAUDE_TALK_ONLY_ARGS, codex: CODEX_TALK_ONLY_ARGS, echo: [] };

/** Each agent runs in its own empty folder, the same one every time: Claude Code files its sessions by working folder. */
const workDir = (roomId: string, participantId: string) => join(config.workRoot, roomId, participantId);

function makeAgent(roomId: string, p: Participant, resume?: AgentResume): Agent {
  const kind = p.agent?.kind;
  const model = p.agent?.model ?? '';
  const cwd = workDir(roomId, p.id);
  mkdirSync(cwd, { recursive: true });
  const info = agentInfo.find((a) => a.kind === kind);
  if (kind !== 'echo' && !info?.available) throw new Error(`${info?.label ?? kind} was not found on this machine.`);
  switch (kind) {
    case 'claude':
      return new ClaudeAgent(config.claudePath as string, cwd, model, config.turnTimeoutMs, resume);
    case 'codex':
      return new CodexAgent(config.codexPath as string, cwd, model, config.turnTimeoutMs, resume);
    case 'echo':
      return new EchoAgent();
    default:
      throw new Error(`${p.label} is not an agent geotalk runs.`);
  }
}

const installer = new Installer({
  paths: Object.fromEntries((['claude', 'codex'] as const).map((k) => [k, agentInfo.find((a) => a.kind === k && a.available)?.path ?? null])) as Record<'claude' | 'codex', string | null>,
  port: config.port,
  node: process.execPath,
  script: join(PROJECT_ROOT, 'src', 'mcp.ts'),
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
    const info = agentInfo.find((a) => a.kind === kind);
    return { path: info?.path ?? null, version: info?.version ?? null, talkOnlyArgs: TALK_ONLY_ARGS[kind], workDir: workDir(roomId, participantId) };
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
    if (a.kind !== 'codex') continue;
    if (a.available) console.log(`    Models: ${a.models.length ? a.models.map((m) => m.id).join(', ') : 'none listed (codex debug models failed); type a name under Other'}`);
    // The other copies the search found, so an old build left behind is easy to spot.
    for (const c of config.codexSearch.candidates.filter((x) => x !== config.codexSearch.chosen)) {
      console.log(`    Not used: ${c.version ?? 'did not run'} (${c.path}, from ${CODEX_FROM[c.source]})`);
    }
  }
  console.log(`  Logs: ${config.runsDir} (${loaded.rooms} room(s) rebuilt, ${loaded.archived} older-format log(s) shown read-only)`);
  for (const note of loaded.notes) console.warn(`  ${note}`);
});

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  board.shutdown();
  server.close();
  setTimeout(() => process.exit(0), 300).unref();
}
// Ctrl+C, a request to end, and on Windows closing the window and Ctrl+Break. After
// anything else, such as a power cut, the next start keeps the apps switched off.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, shutdown);
