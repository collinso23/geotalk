// The library that runs the agents: running a program, reading each one's
// output, and counting tokens. Whole turns on a board are in turns.test.ts.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AbortedError, AgentError, recordOf, usageSince, type AgentOptions } from '../src/agents.ts';
import { CLAUDE_ARGS, ClaudeAgent, ClaudeReader } from '../src/claude.ts';
import { CODEX_ARGS, CodexAgent, CodexReader } from '../src/codex.ts';
import { cleanEnv, runProgram, type ProgramRun } from '../src/program.ts';
import type { Seen, Step } from './stand-in.ts';

const DETAIL = { argv: [], rawLines: [], stderr: '', durationMs: 1 };
const lines = (...events: object[]) => events.map((e) => JSON.stringify(e));

function readClaude(output: string[], { code = 0, stderr = '', allowed = [] as string[] } = {}) {
  const reader = new ClaudeReader(allowed);
  const logged = output.filter((l) => reader.read(l));
  const usage = reader.finish(code, { ...DETAIL, stderr });
  return { ...recordOf(reader.pieces.list), usage, model: reader.model, available: reader.available, logged };
}

function readCodex(output: string[], { code = 0, stderr = '' } = {}) {
  const reader = new CodexReader();
  for (const l of output) reader.read(l);
  const usage = reader.finish(code, { ...DETAIL, stderr });
  return { ...recordOf(reader.pieces.list), usage, threadId: reader.threadId };
}

// ---- Claude Code's output. Shapes copied from real runs on 2026-12-09 and 2026-12-25 (trimmed) ----

const init = (more: object = {}) => ({ type: 'system', subtype: 'init', session_id: 's1', tools: [], mcp_servers: [], model: 'claude-opus-5-5', ...more });
const said = (...content: object[]) => ({ type: 'assistant', message: { content } });
const result = (more: object = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: 'pong', usage: {}, ...more });
const OWN = ['mcp__geotalk_room__post_message', 'mcp__geotalk_room__read_messages'];
const CONNECTED = { tools: OWN, mcp_servers: [{ name: 'geotalk_room', status: 'connected' }] };

test('Claude output: reply text, model, tokens, and what the session has cost so far', () => {
  const r = readClaude(
    lines(
      init(),
      said({ type: 'text', text: 'pong' }),
      result({ total_cost_usd: 0.0123, usage: { input_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 30, output_tokens_details: { thinking_tokens: 12 } } }),
    ),
  );
  assert.equal(r.text, 'pong');
  assert.equal(r.model, 'claude-opus-5-5');
  assert.deepEqual(r.usage, { inputTokens: 125, cachedInputTokens: 100, outputTokens: 30, thinkingTokens: 12, costUsd: 0.0123 });
});

test('Claude output: an error result, or none at all, fails the turn', () => {
  assert.throws(() => readClaude(lines(init(), result({ is_error: true, result: 'Not logged in · Please run /login' })), { code: 1 }), /Not logged in/);
  assert.throws(() => readClaude(['not json'], { code: 1, stderr: 'something went wrong' }), /without a result.*something went wrong/);
});

test("Claude output: thinking, and geotalk's tools with their results", () => {
  const r = readClaude(
    lines(
      init(CONNECTED),
      { type: 'system', subtype: 'thinking_tokens', count: 5 },
      said({ type: 'thinking', thinking: 'They want a greeting.', signature: 'x' }),
      said({ type: 'thinking', thinking: '', signature: 'x' }),
      said({ type: 'text', text: 'Posting.' }, { type: 'tool_use', id: 't1', name: OWN[0], input: { text: 'Hi' } }),
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '{"posted":2}' }] }] } },
      said({ type: 'tool_use', id: 't2', name: OWN[1], input: { from: 0 } }),
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't2', is_error: true, content: [{ type: 'text', text: 'Too low.' }] }] } },
      result({ result: '' }),
    ),
    { allowed: OWN },
  );
  assert.deepEqual(r.thinking, ['They want a greeting.'], 'empty thinking says nothing');
  assert.equal(r.text, 'Posting.');
  assert.deepEqual(r.available, ['post_message', 'read_messages']);
  assert.deepEqual(r.calls, [
    { name: 'post_message', own: true, input: '{"text":"Hi"}', output: '{"posted":2}' },
    { name: 'read_messages', own: true, input: '{"from":0}', error: 'Too low.' },
  ]);
  assert.equal(r.logged.length, 8, 'lines that only count stay out of the log');
});

test('Claude output: a tool call written as plain text is not a tool call', () => {
  // From a real run (2026-12-17): with no tools, the model wrote a call as text.
  const text = '<tool_call><invoke name="Glob"></invoke></tool_call>';
  const r = readClaude(lines(init(), said({ type: 'text', text }), result({ result: text })));
  assert.deepEqual([r.available, r.calls, r.text], [[], [], text]);
});

test('Claude output: a tool that should be off ends the turn, as soon as it is offered or has run', () => {
  assert.throws(() => readClaude(lines(init({ tools: ['Read', 'Bash'] }))), /offered tools that should be off: Read, Bash\./);
  assert.throws(() => readClaude(lines(init({ ...CONNECTED, tools: [...OWN, 'mcp__geotalk__post_message'] })), { allowed: OWN }), /mcp__geotalk__post_message/);
  const use = said({ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'dir' } });
  const came = (more: object) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x', ...more }] } });
  assert.throws(() => readClaude(lines(init(), use, came({}))), /used a tool that should be off: Bash \(\{"command":"dir"\}\)\..*can't undo/);
  assert.equal(readClaude(lines(init(), use, came({ is_error: true }), result())).calls[0].error, 'x', 'asked for in vain: harmless');
  assert.throws(() => readClaude(lines(use, came({ is_error: true }))), /didn't say which tools the model has/, 'its list comes before anything the model says');
  assert.throws(() => readClaude(lines(result())), /didn't say which tools the model has/);
  assert.throws(() => readClaude(lines(init(), use, result())), /asked for a tool that geotalk doesn't know: Bash/, 'no word on how it ended');
  const onServer = said({ type: 'server_tool_use', id: 't2', name: 'web_search', input: { query: 'x' } });
  assert.throws(() => readClaude(lines(init(), onServer)), /used a tool that should be off: web_search/, "runs at Anthropic, so there's no refusal to wait for");
  const placeholder = said({ type: 'tool_use', id: 't1', name: 'DeferredToolPlaceholder', input: {} });
  assert.equal(readClaude(lines(init(), placeholder, came({}), result())).calls.length, 1, 'its own placeholder does nothing');
});

test("Claude output: no turn without geotalk's tools when it should have them", () => {
  assert.throws(() => readClaude(lines(init({ mcp_servers: [{ name: 'geotalk_room', status: 'failed' }] })), { allowed: OWN }), /tools didn't start/);
  assert.throws(() => readClaude(lines(init()), { allowed: OWN }), /tools didn't start/);
});

// ---- Codex's output ---------------------------------------------------------------

const item = (type: string, more: object, event = 'item.completed') => ({ type: event, item: { id: 'item_1', type, ...more } });
const completed = (usage?: object) => ({ type: 'turn.completed', ...(usage ? { usage } : {}) });

test('Codex output: reply text, thread id and tokens, with its thinking counted once', () => {
  const r = readCodex(
    lines(
      { type: 'thread.started', thread_id: '01a25969-dc6f-7272-b288-8e56bc13cbdc' },
      { type: 'turn.started' },
      item('agent_message', { text: 'pong' }),
      completed({ input_tokens: 8418, cached_input_tokens: 6784, output_tokens: 5, reasoning_output_tokens: 2 }),
    ),
  );
  assert.equal(r.text, 'pong');
  assert.equal(r.threadId, '01a25969-dc6f-7272-b288-8e56bc13cbdc');
  assert.deepEqual(r.usage, { inputTokens: 8418, cachedInputTokens: 6784, outputTokens: 5, thinkingTokens: 2 });
});

test('Codex output: a failed turn, or one without an end, is an error; a lost connection it made again is not', () => {
  assert.throws(() => readCodex(lines({ type: 'turn.failed', error: { message: 'usage limit reached' } }), { code: 1 }), /usage limit reached/);
  assert.throws(() => readCodex(lines(item('agent_message', { text: 'half' })), { code: 1, stderr: 'panic' }), /before the end of its turn\. panic/);
  assert.equal(readCodex(lines({ type: 'error', message: 'Reconnecting... 1/5' }, item('agent_message', { text: 'whole' }), completed())).text, 'whole');
});

test('Codex output: thinking and tool calls from its items, but not its warnings', () => {
  const r = readCodex(
    lines(
      // Shapes from a real run (codex-cli 0.178.0-alpha.5, 2026-12-17).
      item('error', { message: 'Model metadata for `x` not found.', severity: 'warning' }),
      item('reasoning', { text: '**Looking**' }),
      item('agent_message', { text: 'I will look.', phase: 'commentary' }),
      item('tool_call', { id: 'item_6', tool: 'exec' }),
      item('mcp_tool_call', { id: 'item_3', server: 'codex', tool: 'list_mcp_resources', arguments: {}, result: { content: [{ type: 'text', text: '{"resources":[]}' }], structured_content: null }, error: null, status: 'completed' }),
      item('mcp_tool_call', { id: 'item_4', server: 'geotalk_room', tool: 'post_message', arguments: { text: 'Hi' }, status: 'in_progress' }, 'item.started'),
      // From the real Codex 0.180 (2026-12-25): a tool that refuses says why in its result.
      item('mcp_tool_call', { id: 'item_4', server: 'geotalk_room', tool: 'post_message', arguments: { text: 'Hi' }, result: { content: [{ type: 'text', text: 'No.' }], structured_content: null }, error: null, status: 'failed' }),
      item('agent_message', { text: 'Nothing there.', phase: 'final_answer' }),
      completed(),
    ),
  );
  assert.equal(r.text, 'I will look.\n\nNothing there.');
  assert.deepEqual(r.thinking, ['**Looking**']);
  assert.deepEqual(r.calls, [
    { name: 'exec' },
    { name: 'list_mcp_resources', input: '{}', output: '{"resources":[]}' },
    { name: 'post_message', own: true, input: '{"text":"Hi"}', error: 'No.' },
  ]);
});

test('Codex output: whatever runs that should be off ends the turn; what was refused does not', () => {
  const ran: [string, object][] = [
    ['command_execution', { command: 'dir', aggregated_output: 'Access is denied.', exit_code: 1, status: 'failed' }],
    ['command_execution', { command: 'dir', status: 'in_progress' }],
    ['file_change', { changes: [{ path: 'a.txt', kind: 'add' }], status: 'completed' }],
    ['file_change', { changes: [], status: 'failed' }], // it may have changed the first of two files
    ['mcp_tool_call', { server: 'geotalk', tool: 'post_message', arguments: {}, status: 'completed' }],
    ['web_search', { query: 'x' }],
    ['something_new', {}],
  ];
  for (const [type, more] of ran) assert.throws(() => readCodex(lines(item(type, more))), /used a tool that should be off/, type);
  const refused: [string, object][] = [
    ['command_execution', { command: 'dir', status: 'declined' }],
    ['file_change', { changes: [], status: 'declined' }],
  ];
  for (const [type, more] of refused) assert.ok(readCodex(lines(item(type, more), completed())).calls[0].error, type);
});

test('Codex output: a tool that comes as a bare name', () => {
  // The real Codex 0.180 prints this for what the model asks for in vain. If it runs, it is an item of another kind.
  for (const tool of ['apply_patch', 'exec_command', 'shell_command', 'mcp__geotalk__post_message']) {
    assert.deepEqual(readCodex(lines(item('tool_call', { tool }), completed())).calls, [{ name: tool, error: 'refused' }]);
  }
  const own = readCodex(lines(item('tool_call', { tool: 'mcp__geotalk_room__post_message' }), completed())).calls[0];
  assert.equal(own.own, true, 'it meant to post or keep a note, so its closing text stays private');
  assert.throws(() => readCodex(lines(item('tool_call', { tool: 'view_image' }))), /asked for a tool that geotalk doesn't know: view_image\. It doesn't say whether the tool ran/);
});

// ---- running a program ------------------------------------------------------------

const node = process.execPath;
const program = (code: string, more: Partial<ProgramRun> = {}) =>
  runProgram({ command: [node], argv: ['-e', code], input: '', cwd: process.cwd(), timeoutMs: 10_000, signal: new AbortController().signal, ...more });
const FOREVER = 'setInterval(() => {}, 1000)';

test('a program gets its input on stdin, and its lines are passed on as they come', async () => {
  const came: string[] = [];
  const r = await program("process.stdin.on('data', d => process.stdout.write(String(d).toUpperCase() + '\\n'))", {
    input: 'hello\nskip me\nwörld',
    onLine: (l) => (came.push(l), l !== 'SKIP ME'),
  });
  assert.equal(r.code, 0);
  assert.deepEqual(came, ['HELLO', 'SKIP ME', 'WÖRLD']);
  assert.deepEqual(r.rawLines, ['HELLO', 'WÖRLD'], 'a line can be left out of the log');
});

test('a program is stopped when it takes too long, writes too much, is aborted, or its output is refused', async () => {
  const fails = (run: Promise<unknown>, message: RegExp) => assert.rejects(run, (err: unknown) => err instanceof AgentError && message.test(err.message));
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 100);
  const ending: string[] = [];
  const onEnding = (why: string) => ({ onEnding: () => void ending.push(why) });
  await Promise.all([
    fails(program(FOREVER, { timeoutMs: 300, ...onEnding('late') }), /No reply within/),
    fails(program(`const s = 'x'.repeat(1e6); setInterval(() => process.stdout.write(s), 1)`), /far more output/),
    fails(program(`console.log('bad'); ${FOREVER}`, { onLine: () => { throw new Error('Not that.'); }, ...onEnding('refused') }), /^Not that\.$/),
    fails(program('', { command: ['C:/definitely/not/here.exe'], ...onEnding('never started') }), /Could not start/),
    assert.rejects(program(`console.log('so far'); ${FOREVER}`, { signal: controller.signal, ...onEnding('stopped') }), (err: unknown) => err instanceof AbortedError && err.detail !== undefined),
    assert.rejects(program(FOREVER, { signal: AbortSignal.abort() }), AbortedError),
    program('', onEnding('by itself')),
  ]);
  assert.deepEqual(ending.sort(), ['late', 'refused', 'stopped'], 'said once, and only when geotalk ends it');
});

test('a program is told nothing about the session geotalk was started from', () => {
  const before = { ...process.env };
  try {
    Object.assign(process.env, { CLAUDE_CODE_SESSION_ID: 'x', ANTHROPIC_API_KEY: 'x', OPENAI_API_KEY: 'x', MCP_TIMEOUT: '1', GEOTALK_ROOM_KEY: 'old', CODEX_HOME: 'C:/mine', CLAUDE_CONFIG_DIR: 'C:/mine too' });
    const names = Object.keys(cleanEnv({ ADDED: '1' })).filter((n) => /claude|anthropic|openai|mcp_|geotalk|codex|added/i.test(n));
    assert.deepEqual(names.sort(), ['ADDED', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME'], 'only where your settings and sign-in are');
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
  }
});

// ---- the options, and counting per turn (with the stand-in program) --------------------

const STAND_IN = join(import.meta.dirname, 'stand-in.ts');

function standIn(kind: 'claude' | 'codex', turns: number, more: Partial<AgentOptions> = {}) {
  const cwd = more.cwd ?? mkdtempSync(join(tmpdir(), 'geotalk-agents-'));
  writeFileSync(join(cwd, 'script.json'), JSON.stringify(Array.from({ length: turns }, (_, i): Step[] => [{ say: `reply ${i + 1}` }])));
  const options: AgentOptions = { command: [node, STAND_IN, kind], cwd, model: '', timeoutMs: 20_000, ...more };
  const agent = kind === 'claude' ? new ClaudeAgent(options) : new CodexAgent(options);
  const send = (input: string) => agent.send(input, { signal: new AbortController().signal });
  const seen = () => readFileSync(join(cwd, 'seen.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Seen);
  return { send, seen, cwd };
}

for (const kind of ['claude', 'codex'] as const) {
  test(`${kind}: tokens and cost are each turn's own, also after a restart`, async () => {
    const perTurn = { inputTokens: 125, cachedInputTokens: 100, outputTokens: 30, thinkingTokens: 12, ...(kind === 'claude' ? { costUsd: 0.5 } : {}) };
    const a = standIn(kind, 5);
    assert.deepEqual((await a.send('one')).usage, perTurn);
    const second = await a.send('two');
    assert.deepEqual(second.usage, perTurn);
    assert.equal(second.text, 'reply 2');

    // Continuing from what the log says gives the same counts per turn.
    const { sessionId = '', usageTotals } = second;
    const resumed = standIn(kind, 5, { cwd: a.cwd, resume: { sessionId, usageTotals } });
    assert.deepEqual((await resumed.send('three')).usage, perTurn);

    // With no record of what came before, no number is better than a wrong one.
    const unknown = await standIn(kind, 5, { cwd: a.cwd, resume: { sessionId } }).send('four');
    const { costUsd: _cost, ...tokens } = perTurn;
    assert.deepEqual(unknown.usage, kind === 'claude' ? tokens : undefined);
    assert.ok(unknown.usageTotals);
  });

  test(`${kind}: every turn has the options that make it talk-only`, async () => {
    const a = standIn(kind, 2, { model: 'some-model' });
    await a.send('one');
    await a.send('two');
    const [first, second] = a.seen();
    const talkOnly = kind === 'claude' ? CLAUDE_ARGS : CODEX_ARGS;
    for (const { argv, key } of [first, second]) {
      const at = argv.indexOf(talkOnly[0]);
      assert.deepEqual(argv.slice(at, at + talkOnly.length), talkOnly);
      assert.equal(argv[argv.indexOf(kind === 'claude' ? '--model' : '-m') + 1], 'some-model');
      assert.ok(!argv.join(' ').includes('geotalk_room'), 'no key, no tools');
      assert.equal(key, undefined);
    }
    assert.ok(!first.argv.includes(kind === 'claude' ? '--resume' : 'resume'));
    const session = kind === 'claude' ? first.argv.at(-1) : `thread-${first.pid}`;
    assert.deepEqual(kind === 'claude' ? second.argv.slice(-2) : second.argv.slice(0, 3), kind === 'claude' ? ['--resume', session] : ['exec', 'resume', session]);
  });
}

test("an agent that isn't in its own conversation any more is stopped before it can answer", () => {
  const claude = new ClaudeReader([], undefined, 's1');
  assert.equal(claude.read(lines(init())[0]), true);
  for (const line of lines(init({ session_id: 's2' }), init({ session_id: undefined }), result({ session_id: 's2' }))) {
    assert.throws(() => claude.read(line), /isn't in the session it was asked for\. It wouldn't remember this room\. Remove this agent and add a new one/);
  }
  const codex = new CodexReader(undefined, 't1');
  codex.read(lines({ type: 'thread.started', thread_id: 't1' })[0]);
  assert.throws(() => codex.read(lines({ type: 'thread.started', thread_id: 't2' })[0]), /started another thread instead of continuing this one\. It wouldn't remember this room/);
});

test('codex: no thread, no turn; a turn without counts makes the next one unknown, not wrong', async () => {
  // Codex that prints the given lines, one list for each turn.
  const cwd = mkdtempSync(join(tmpdir(), 'geotalk-agents-'));
  const prints = (turns: object[][]) => {
    writeFileSync(join(cwd, 'turns.json'), JSON.stringify(turns));
    const code = "const fs = require('fs'); const turns = JSON.parse(fs.readFileSync('turns.json', 'utf8')); for (const e of turns.shift()) console.log(JSON.stringify(e)); fs.writeFileSync('turns.json', JSON.stringify(turns));";
    const agent = new CodexAgent({ command: [node, '-e', code], cwd, model: '', timeoutMs: 20_000 });
    return () => agent.send('Hi', { signal: new AbortController().signal });
  };
  const thread = { type: 'thread.started', thread_id: 't1' };
  const done = (n?: number) => ({ type: 'turn.completed', ...(n ? { usage: { input_tokens: 10 * n, cached_input_tokens: 0, output_tokens: n, reasoning_output_tokens: 0 } } : {}) });
  await assert.rejects(prints([[done(1)]]), /didn't say which thread this turn is in/);

  const send = prints([[thread, done(1)], [thread, done()], [thread, done(3)], [thread, done(4)]]);
  const inputs = [];
  for (let i = 0; i < 4; i++) inputs.push((await send()).usage?.inputTokens);
  assert.deepEqual(inputs, [10, undefined, undefined, 10], 'the third would count the second one too');
});

test('what the gate adds to a turn reaches the program', async () => {
  const says = (...events: object[]) => [node, '-e', `for (const e of ${JSON.stringify(events)}) console.log(JSON.stringify(e))`, '--'];
  const options = { cwd: mkdtempSync(join(tmpdir(), 'geotalk-agents-')), model: 'the-model', timeoutMs: 20_000 };
  const claude = new ClaudeAgent({ ...options, resume: { sessionId: 's1' }, command: says(init({ session_id: 's1' }), result()) });
  const codex = new CodexAgent({ ...options, command: says({ type: 'thread.started', thread_id: 't1' }, { type: 'turn.completed' }) });
  for (const agent of [claude, codex]) {
    const { argv } = await agent.send('Hi', { signal: new AbortController().signal, args: ['--one', 'two'] });
    assert.match(argv?.join(' ') ?? '', /the-model --one two/);
  }
});

test('talk-only: what each program is told to leave out', () => {
  // These lists are the protection, so losing an item must not go unnoticed.
  const claude = CLAUDE_ARGS.join(' ');
  for (const option of ['--tools  ', '--strict-mcp-config', '--setting-sources  ', '--disable-slash-commands', '--permission-mode dontAsk', '"crossSessionInbound":"refuse"']) assert.ok(`${claude} `.includes(option), option);
  const codex = CODEX_ARGS.join(' ');
  for (const option of ['--ignore-user-config', '--ignore-rules', 'sandbox_mode="read-only"', 'approval_policy="never"', '--web-search disabled', 'agents.enabled=false', 'skills.include_instructions=false']) assert.ok(codex.includes(option), option);
  for (const feature of ['shell_tool', 'unified_exec', 'multi_agent', 'browser_use', 'computer_use', 'apps', 'plugins', 'hooks', 'memories']) assert.ok(codex.includes(`features.${feature}=false`), feature);
});

test("counts that can't be compared give no number", () => {
  const a = { inputTokens: 10, cachedInputTokens: 5, outputTokens: 3 };
  assert.deepEqual(usageSince({ inputTokens: 15, cachedInputTokens: 5, outputTokens: 4 }, a), { inputTokens: 5, cachedInputTokens: 0, outputTokens: 1 });
  assert.equal(usageSince({ inputTokens: 9, cachedInputTokens: 5, outputTokens: 4 }, a), undefined, 'one went down');
  // Saved before 2026-12-25, when Codex's thinking was counted twice.
  assert.equal(usageSince({ inputTokens: 15, cachedInputTokens: 5, outputTokens: 4, thinkingTokens: 1 }, a), undefined);
});
