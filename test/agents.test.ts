import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AbortedError, AgentError, CodexAgent, parseClaudeOutput, parseCodexOutput, runProcess } from '../src/agents.ts';

// Shapes copied from real headless runs on 2026-12-09 (trimmed).
const claudeOk = [
  '{"type":"system","subtype":"init","session_id":"s1","tools":[],"mcp_servers":[],"model":"claude-opus-5-5"}',
  '{"type":"assistant","message":{"content":[{"type":"text","text":"pong"}]}}',
  '{"type":"result","subtype":"success","is_error":false,"result":"pong","total_cost_usd":0.0123,"usage":{"input_tokens":5,"cache_read_input_tokens":100,"cache_creation_input_tokens":20,"output_tokens":3}}',
];
const claudeNotLoggedIn = [
  '{"type":"system","subtype":"init","session_id":"s1","tools":[],"model":"claude-sonnet-4-6"}',
  '{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login","usage":{}}',
];
const codexOk = [
  '{"type":"thread.started","thread_id":"01a25969-dc6f-7272-b288-8e56bc13cbdc"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"pong"}}',
  '{"type":"turn.completed","usage":{"input_tokens":8418,"cached_input_tokens":6784,"output_tokens":5,"reasoning_output_tokens":2}}',
];

test('Claude output: reply text, model and usage', () => {
  const r = parseClaudeOutput(claudeOk, 0, '');
  assert.ok(!('error' in r));
  assert.equal(r.text, 'pong');
  assert.equal(r.model, 'claude-opus-5-5');
  assert.deepEqual(r.usage, { inputTokens: 125, cachedInputTokens: 100, outputTokens: 3, costUsd: 0.0123 });
});

test('Claude output: an error result becomes an error', () => {
  const r = parseClaudeOutput(claudeNotLoggedIn, 1, '');
  assert.ok('error' in r);
  assert.match(r.error, /Not logged in/);
});

test('Claude output: no result line becomes an error with stderr', () => {
  const r = parseClaudeOutput(['not json'], 1, 'something went wrong');
  assert.ok('error' in r);
  assert.match(r.error, /without a result.*something went wrong/);
});

test('Codex output: reply text, thread id and usage', () => {
  const r = parseCodexOutput(codexOk, 0, '');
  assert.ok(!('error' in r));
  assert.equal(r.text, 'pong');
  assert.equal(r.threadId, '01a25969-dc6f-7272-b288-8e56bc13cbdc');
  assert.deepEqual(r.usage, { inputTokens: 8418, cachedInputTokens: 6784, outputTokens: 7 });
});

test('Codex output: a failed turn becomes an error but keeps the thread id', () => {
  const r = parseCodexOutput(
    ['{"type":"thread.started","thread_id":"t9"}', '{"type":"turn.failed","error":{"message":"usage limit reached"}}'],
    1,
    '',
  );
  assert.ok('error' in r);
  assert.match(r.error, /usage limit reached/);
  assert.equal(r.threadId, 't9');
});

const node = process.execPath;
const echoStdin = "process.stdin.on('data', d => process.stdout.write(String(d).toUpperCase() + '\\n'))";

test('runProcess passes the input on stdin and collects output lines', async () => {
  const r = await runProcess(node, ['-e', echoStdin], 'hello\nworld', process.cwd(), new AbortController().signal, 10_000);
  assert.equal(r.code, 0);
  assert.deepEqual(r.lines, ['HELLO', 'WORLD']);
});

test('runProcess stops a process that runs past the timeout', async () => {
  await assert.rejects(
    runProcess(node, ['-e', 'setTimeout(() => {}, 60000)'], '', process.cwd(), new AbortController().signal, 300),
    (err: unknown) => err instanceof AgentError && /No reply within/.test(err.message),
  );
});

test('runProcess can be aborted', async () => {
  const controller = new AbortController();
  const p = runProcess(node, ['-e', 'setTimeout(() => {}, 60000)'], '', process.cwd(), controller.signal, 60_000);
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(p, (err: unknown) => err instanceof AbortedError);
});

test('runProcess reports a missing executable', async () => {
  await assert.rejects(
    runProcess('C:/definitely/not/here.exe', [], '', process.cwd(), new AbortController().signal, 5_000),
    (err: unknown) => err instanceof AgentError && /Could not start/.test(err.message),
  );
});

test('Codex runs without the user config.toml and subagents, on the first turn and on resume', async () => {
  // Node stands in for codex.exe: it fails at once, and the error carries the argv that was used.
  const cwd = mkdtempSync(join(tmpdir(), 'geotalk-argv-'));
  for (const threadId of [undefined, 'thread-1']) {
    const agent = new CodexAgent(node, cwd, '', 10_000, threadId);
    const err = await agent.send('hi', new AbortController().signal).catch((e: unknown) => e);
    assert.ok(err instanceof AgentError);
    assert.ok(err.detail.argv.includes('--ignore-user-config'));
    assert.ok(err.detail.argv.includes('agents.enabled=false'));
    assert.deepEqual(err.detail.argv.slice(0, threadId ? 3 : 1), threadId ? ['exec', 'resume', threadId] : ['exec']);
  }
});
