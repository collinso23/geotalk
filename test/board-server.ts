// A real board server for tests, on a temporary port with a temporary runs
// folder. Agents are echo agents (no process, no tokens).

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { EchoAgent } from '../src/agents.ts';
import type { AgentInfo } from '../src/config.ts';
import { createBoard, type BoardDeps } from '../src/http.ts';
import type { Installer } from '../src/install.ts';
import type { Append } from '../src/log.ts';

const AGENTS: AgentInfo[] = [
  { kind: 'claude', label: 'Claude Code', path: null, version: null, available: false, models: [] },
  { kind: 'codex', label: 'Codex', path: null, version: null, available: false, models: [] },
  { kind: 'echo', label: 'Echo (test, no tokens)', path: null, version: null, available: true, models: [] },
];

/**
 * `port` 0 picks a free one. `replyMs` is how long each agent takes to reply.
 * `deps` replaces parts of the board, e.g. how agents are made; it is given the
 * way to find the port.
 */
export async function startBoard(
  runsDir: string,
  options: {
    port?: number;
    installer?: Installer;
    testBoard?: boolean;
    now?: () => number;
    replyMs?: number;
    append?: Append;
    newId?: () => string;
    deps?: (port: () => number) => Partial<BoardDeps>;
  } = {},
) {
  const board = createBoard({
    runsDir,
    installer: options.installer,
    testBoard: options.testBoard,
    now: options.now,
    append: options.append,
    newId: options.newId,
    pageDir: join(runsDir, 'no-page-here'),
    agentInfo: AGENTS,
    limits: { defaultTurnLimit: 4 },
    talkOnlyArgs: { claude: [], codex: [], echo: [] },
    makeAgent: () => new EchoAgent(options.replyMs ?? 0),
    describeAgent: (roomId, pid) => ({ workDir: join(runsDir, 'work', roomId, pid) }),
    ...options.deps?.(() => port),
  });
  board.loadSaved();
  const server = createServer(board.handler);
  await new Promise<void>((r) => server.listen(options.port ?? 0, '127.0.0.1', r));
  const port: number = (server.address() as AddressInfo).port;
  board.setPort(port);
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: 'GET' | 'POST', path: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const close = async () => {
    await board.shutdown();
    await new Promise((r) => server.close(r));
  };
  return { board, port, call, close };
}
