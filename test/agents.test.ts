import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AbortedError, AgentError, CodexAgent, parseClaudeOutput, parseCodexOutput, runProcess, usageSince } from '../src/agents.ts';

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
    const agent = new CodexAgent(node, cwd, '', 10_000, threadId ? { sessionId: threadId } : undefined);
    const err = await agent.send('hi', new AbortController().signal).catch((e: unknown) => e);
    assert.ok(err instanceof AgentError);
    assert.ok(err.detail.argv.includes('--ignore-user-config'));
    assert.ok(err.detail.argv.includes('agents.enabled=false'));
    assert.deepEqual(err.detail.argv.slice(0, threadId ? 3 : 1), threadId ? ['exec', 'resume', threadId] : ['exec']);
  }
});

// ---- tool activity, read from the CLI's own output -------------------------

test('Claude output: the tools it had and the calls it made, with their results', () => {
  const r = parseClaudeOutput(
    [
      '{"type":"system","subtype":"init","session_id":"s1","tools":["Read","Glob"],"model":"claude-haiku-5-5"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Looking."},{"type":"tool_use","id":"tu1","name":"Glob","input":{"pattern":"*"}}]}}',
      '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tu1","content":"README.txt"}]}}',
      '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"tu2","name":"Read","input":{"file_path":"secret.txt"}}]}}',
      '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"tu2","is_error":true,"content":[{"type":"text","text":"File does not exist."}]}]}}',
      '{"type":"result","subtype":"success","is_error":false,"result":"It has README.txt.","usage":{}}',
    ],
    0,
    '',
  );
  assert.ok(!('error' in r));
  assert.deepEqual(r.tools, {
    available: ['Read', 'Glob'],
    calls: [
      { name: 'Glob', input: '{"pattern":"*"}', output: 'README.txt' },
      { name: 'Read', input: '{"file_path":"secret.txt"}', error: 'File does not exist.' },
    ],
  });
});

test('Claude output: a tool call written as plain text is not a tool call', () => {
  // From a real run (2026-12-17): with no tools, the model wrote a call as text.
  const r = parseClaudeOutput(
    [
      '{"type":"system","subtype":"init","session_id":"s1","tools":[],"model":"claude-haiku-5-5"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"<tool_call><invoke name=\\"Glob\\"></invoke></tool_call>"}]}}',
      '{"type":"result","subtype":"success","is_error":false,"result":"<tool_call><invoke name=\\"Glob\\"></invoke></tool_call>","usage":{}}',
    ],
    0,
    '',
  );
  assert.ok(!('error' in r));
  assert.deepEqual(r.tools, { available: [], calls: [] });
});

test('Codex output: tool calls from its items, but not its reasoning or warnings', () => {
  const r = parseCodexOutput(
    [
      '{"type":"thread.started","thread_id":"t1"}',
      // Shapes from a real run (codex-cli 0.178.0-alpha.5, 2026-12-17), plus a failed command.
      '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Model metadata for `x` not found.","severity":"warning"}}',
      '{"type":"item.completed","item":{"id":"item_1","type":"reasoning","text":"thinking"}}',
      '{"type":"item.completed","item":{"id":"item_2","type":"agent_message","text":"I will look.","phase":"commentary"}}',
      '{"type":"item.completed","item":{"id":"item_6","type":"tool_call","tool":"exec"}}',
      '{"type":"item.completed","item":{"id":"item_3","type":"mcp_tool_call","server":"codex","tool":"list_mcp_resources","arguments":{},"result":{"content":[{"type":"text","text":"{\\"resources\\":[]}"}],"structured_content":null},"error":null,"status":"completed"}}',
      '{"type":"item.completed","item":{"id":"item_4","type":"command_execution","command":"dir","aggregated_output":"Access is denied.","exit_code":1,"status":"failed"}}',
      '{"type":"item.completed","item":{"id":"item_5","type":"agent_message","text":"Nothing there.","phase":"final_answer"}}',
      '{"type":"turn.completed","usage":{"input_tokens":10,"cached_input_tokens":0,"output_tokens":2}}',
    ],
    0,
    '',
  );
  assert.ok(!('error' in r));
  assert.equal(r.text, 'I will look.\n\nNothing there.');
  assert.deepEqual(r.tools, {
    calls: [
      { name: 'exec' },
      { name: 'list_mcp_resources', input: '{}', output: '{"resources":[]}' },
      { name: 'shell command', input: 'dir', output: 'Access is denied.', error: 'exit code 1 (failed)' },
    ],
  });
});

// ---- Codex token use: its counts are running totals for the thread ---------

test("Codex usage is each turn's share of the thread's running totals", async () => {
  // A stand-in codex: node runs the file named "exec" in its working folder
  // (the first argument is always exec). Each run adds 1000 input, 800 cached
  // and 10+1 output tokens to the thread's totals, as real Codex reports them.
  const cwd = mkdtempSync(join(tmpdir(), 'geotalk-codex-usage-'));
  writeFileSync(
    join(cwd, 'exec'),
    `const fs = require('fs');
const k = (fs.existsSync('count') ? Number(fs.readFileSync('count', 'utf8')) : 0) + 1;
fs.writeFileSync('count', String(k));
const thread = process.argv[2] === 'resume' ? process.argv[3] : 'thread-1';
console.log(JSON.stringify({ type: 'thread.started', thread_id: thread }));
console.log(JSON.stringify({ type: 'item.completed', item: { id: 'i', type: 'agent_message', text: 'reply ' + k } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1000 * k, cached_input_tokens: 800 * k, output_tokens: 10 * k, reasoning_output_tokens: k } }));
`,
  );
  const perTurn = { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 11 };
  const signal = new AbortController().signal;

  const agent = new CodexAgent(node, cwd, '', 10_000);
  const t1 = await agent.send('one', signal);
  const t2 = await agent.send('two', signal);
  assert.deepEqual(t1.usage, perTurn);
  assert.deepEqual(t2.usage, perTurn);
  assert.deepEqual(t2.usageTotals, { inputTokens: 2000, cachedInputTokens: 1600, outputTokens: 22 });

  // After a restart: continuing from the totals in the log gives the same per-turn counts.
  const resumed = new CodexAgent(node, cwd, '', 10_000, { sessionId: 'thread-1', usageTotals: t2.usageTotals });
  assert.deepEqual((await resumed.send('three', signal)).usage, perTurn);

  // With no record of the earlier totals, no count is better than a wrong one.
  const unknown = new CodexAgent(node, cwd, '', 10_000, { sessionId: 'thread-1' });
  const t4 = await unknown.send('four', signal);
  assert.equal(t4.usage, undefined);
  assert.deepEqual(t4.usageTotals, { inputTokens: 4000, cachedInputTokens: 3200, outputTokens: 44 });
});

test('usageSince refuses counts that went down', () => {
  const a = { inputTokens: 10, cachedInputTokens: 5, outputTokens: 3 };
  assert.deepEqual(usageSince({ inputTokens: 15, cachedInputTokens: 5, outputTokens: 4 }, a), { inputTokens: 5, cachedInputTokens: 0, outputTokens: 1 });
  assert.equal(usageSince({ inputTokens: 9, cachedInputTokens: 5, outputTokens: 4 }, a), undefined);
});
