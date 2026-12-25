// Runs one program for one turn: starts it with a clean environment, passes on
// its output line by line, and ends it, with everything it started, when the
// turn is stopped, takes too long or writes too much.

import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { join } from 'node:path';
import { AbortedError, AgentError, type FailureDetail } from './agents.ts';

export interface ProgramRun {
  /** The program, and any arguments that come before `argv`. */
  command: string[];
  argv: string[];
  /** Goes in on stdin, so it is on no command line. */
  input: string;
  cwd: string;
  /** Added to the clean environment. */
  env?: Record<string, string>;
  timeoutMs: number;
  signal: AbortSignal;
  /**
   * Called with each line of output as it arrives. Return false to leave the
   * line out of the log. An error thrown here ends the program and the turn.
   */
  onLine?: (line: string) => boolean | void;
  /** Called when geotalk starts to end the program (see Turn.onEnding). */
  onEnding?: () => void;
}

const STDERR_CAP = 20_000;
/** Far more than a talk-only turn writes. */
const OUTPUT_CAP = 20_000_000;
/** How long a program gets to be gone after it was ended, or to close its output after it finished. */
export const GRACE_MS = 5_000;

/** Keys, ids and settings of the Claude or Codex session geotalk may have been started from. */
const NOT_PASSED_ON = /^(CLAUDE|ANTHROPIC|CODEX|OPENAI|MCP_|GEOTALK|ELECTRON)/i;
/** Where each program keeps its settings and sign-in, if you moved that. */
const PASSED_ON = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'];

export function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const kept = Object.entries(process.env).filter(([name]) => PASSED_ON.includes(name.toUpperCase()) || !NOT_PASSED_ON.test(name));
  return { ...Object.fromEntries(kept), ...extra };
}

/** Ends a program and everything it started. */
function endTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  const isGone = child.exitCode !== null || child.signalCode !== null;
  if (process.platform === 'win32') {
    if (isGone) return; // what it started can't be found through it any more
    // Ending only the program would leave what it started. The second way is for when the first fails.
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    execFile(taskkill, ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => child.kill());
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL'); // the whole group, also when the program itself is gone: see `detached` below
  } catch {
    if (!isGone) child.kill('SIGKILL');
  }
}

/** Rejects with AbortedError if the turn was stopped, and with AgentError if the program couldn't run to its end. */
export function runProgram(run: ProgramRun): Promise<{ code: number | null } & FailureDetail> {
  const { argv, signal, timeoutMs } = run;
  const [exe, ...first] = run.command;
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AbortedError());
      return;
    }
    const started = Date.now();
    const rawLines: string[] = [];
    let stderr = '';
    let pending = '';
    let size = 0;
    let settled = false;
    /** Why geotalk ended the program: a message, or null if you stopped the turn. */
    let ended: { why: string | null } | undefined;
    const detail = (): FailureDetail => ({ argv, rawLines, stderr, durationMs: Date.now() - started });

    const cannotStart = (err: unknown) => reject(new AgentError(`Could not start ${exe}: ${err instanceof Error ? err.message : String(err)}`, detail()));

    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(exe, [...first, ...argv], { cwd: run.cwd, env: cleanEnv(run.env), windowsHide: true, detached: process.platform !== 'win32' });
    } catch (err) {
      return cannotStart(err);
    }

    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(grace);
      signal.removeEventListener('abort', onAbort);
      finish();
    };
    const end = (why: string | null) => {
      if (ended || settled) return;
      ended = { why };
      run.onEnding?.();
      endTree(child);
      grace = setTimeout(() => settle(() => reject(new AgentError(`The program could not be stopped (process ${child.pid}). End it in Task Manager.`, detail()))), GRACE_MS);
    };
    const onAbort = () => end(null);
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => end(`No reply within ${Math.round(timeoutMs / 1000)} s; the program was stopped.`), timeoutMs);
    let grace: NodeJS.Timeout | undefined;

    const take = (line: string) => {
      if (!line.trim() || ended) return;
      try {
        if (run.onLine?.(line) !== false) rawLines.push(line);
      } catch (err) {
        rawLines.push(line);
        end(err instanceof Error ? err.message : String(err));
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      size += chunk.length;
      if (size > OUTPUT_CAP) return end('The program wrote far more output than a turn needs, so it was stopped.');
      pending += chunk;
      const parts = pending.split(/\r?\n/);
      pending = parts.pop() ?? '';
      for (const line of parts) take(line);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      if (stderr.length < STDERR_CAP) stderr += chunk.slice(0, STDERR_CAP - stderr.length);
    });
    child.stdin.on('error', () => {
      /* the program may exit before reading its input; the close handler reports it */
    });

    child.on('error', (err) => settle(() => cannotStart(err)));
    // Something it started can hold its output open after it is gone.
    child.on('exit', () => {
      setTimeout(() => {
        if (!settled) endTree(child);
        child.stdout.destroy();
        child.stderr.destroy();
      }, GRACE_MS).unref();
    });
    child.on('close', (code) => {
      take(pending);
      settle(() => {
        if (!ended) return resolve({ code, ...detail() });
        reject(ended.why === null ? new AbortedError(detail()) : new AgentError(ended.why, detail()));
      });
    });

    child.stdin.end(run.input, 'utf8');
  });
}
