// When the self-check runs, and what happens when it fails. The programs are
// fakes here; `npm run talk-check` checks the real ones, with a fake model.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AbortedError, type Agent } from '../src/agents.ts';
import { SaveError } from '../src/room.ts';
import { checksLog, Gate, libraryVersion, realPrograms, saveModelList, type ModelList, type Programs } from '../src/talk-check.ts';
import { FakeAgent, until } from './helpers.ts';

/** A computer with a Claude Code and a Codex, and what a check of each model finds. */
function computer(runsDir = mkdtempSync(join(tmpdir(), 'geotalk-gate-'))) {
  const state = {
    file: 'a' as string | null,
    version: '2.1.340 (Claude Code)' as string | null,
    list: undefined as ModelList | undefined,
    wrong: {} as Record<string, string[]>,
    /** What takes until it is ended. */
    slow: '' as '' | 'find' | 'check',
    /** Whether that has begun. */
    begun: false,
  };
  const untilEnded = (signal: AbortSignal) => {
    state.begun = true;
    return new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
  };
  const checked: string[][] = [];
  const news: string[] = [];
  const programs: Programs = {
    label: (kind) => (kind === 'claude' ? 'Claude Code' : 'Codex'),
    find: async (_kind, signal) => {
      if (state.slow === 'find') await untilEnded(signal);
      return state.file === null || signal.aborted ? null : { file: state.file, list: state.list };
    },
    version: async () => state.version,
    check: async (kind, models, args, signal) => {
      checked.push([kind, ...models, ...args]);
      if (state.slow === 'check') await untilEnded(signal);
      if (signal.aborted) throw new Error('ended halfway');
      return new Map(models.map((m) => [m, state.wrong[m] ?? []]));
    },
  };
  /** As after a restart of geotalk: only the log is left. */
  const gate = (library = 'v1') => new Gate(programs, { ...checksLog(runsDir), library, onChecked: (kind) => news.push(kind) });
  /** As `npm run talk-check`: whatever passed before, it checks again. */
  const command = () => new Gate(programs, { log: checksLog(runsDir).log, library: 'v1' });
  return { state, checked, news, programs, gate, command };
}

test('a version and model are checked once, and again after an update of either side', async () => {
  const { state, checked, news, gate } = computer();
  const first = gate();
  await Promise.all([first.ready('claude', ['', 'opus']), first.ready('claude', ['opus'])]);
  assert.deepEqual(checked, [['claude', '', 'opus']], 'the second one waited for the first');
  assert.deepEqual(news, ['claude']);
  await first.ready('claude', ['haiku']);
  await first.ready('codex', ['']);
  assert.deepEqual(checked.splice(0), [['claude', '', 'opus'], ['claude', 'haiku'], ['codex', '']]);

  const second = gate();
  await second.ready('claude', ['', 'opus', 'haiku']);
  assert.deepEqual(checked, [], 'remembered across a restart');
  Object.assign(state, { file: 'b', version: '2.1.341 (Claude Code)' });
  await second.ready('claude', ['opus']);
  assert.deepEqual(checked.splice(0), [['claude', 'opus']], 'Claude Code was updated while geotalk was running');
  await gate('v2').ready('claude', ['opus']);
  assert.deepEqual(checked, [['claude', 'opus']], "geotalk's own part changed");
  assert.match(libraryVersion(), /^[0-9a-f]{12}$/);
});

test('an agent that fails the check gets no turn, and the reason says what was found', async () => {
  const { state, checked, gate } = computer();
  state.wrong = { opus: ['It could open a web page.'] };
  const g = gate();
  const agent = new FakeAgent('A');
  const turn = { signal: new AbortController().signal };
  await assert.rejects(g.guard(agent, 'claude', 'opus').send('Hi', turn), {
    message: "Claude Code 2.1.340 with opus didn't pass geotalk's check that it can only talk, so geotalk doesn't run it. It could open a web page.",
  });
  assert.equal(agent.inputs.length, 0, 'it was never started');
  assert.equal(g.refusal('claude', 'opus')?.includes('web page'), true);
  assert.equal(g.refusal('claude', ''), undefined);
  assert.equal((await g.guard(agent, 'claude', '').send('Hi', turn)).text, 'A reply 1', 'another model may');

  // A failure is not remembered: the computer may only have been slow.
  state.wrong = {};
  await g.guard(agent, 'claude', 'opus').send('Hi', turn);
  assert.deepEqual(checked, [['claude', 'opus'], ['claude', ''], ['claude', 'opus']]);
  assert.equal(g.refusal('claude', 'opus'), undefined);
});

test('the latest check counts: a failed one takes back an earlier pass', async () => {
  const { state, checked, gate, command } = computer();
  await gate().ready('claude', ['', 'opus']);
  state.wrong = { opus: ['It could read a file.'] };
  await assert.rejects(command().ready('claude', ['', 'opus']), /with opus didn't pass/);
  state.wrong = {};
  checked.length = 0;
  await gate().ready('claude', ['', 'opus']);
  assert.deepEqual(checked, [['claude', 'opus']], 'the other one passed both times');
});

test('a result that cannot be saved counts for as long as geotalk runs', async (t) => {
  const { state, checked, programs } = computer();
  const warned = t.mock.method(console, 'warn', () => {});
  const gate = new Gate(programs, { log: { write: () => { throw new SaveError('Not saved.', new Error('disk full')); } }, library: 'v1' });
  state.wrong = { opus: ['It could read a file.'] };
  await assert.rejects(gate.ready('claude', ['', 'opus']), /with opus didn't pass/);
  await gate.ready('claude', ['']);
  assert.deepEqual([gate.problem('claude', ''), gate.problem('claude', 'opus')], [undefined, 'It could read a file.']);
  assert.deepEqual(checked, [['claude', '', 'opus']], 'the one that passed is not checked again');
  assert.match(String(warned.mock.calls[0]?.arguments[0]), /couldn't save this result[^]*disk full/);
});

test('what was found with an earlier version is no longer held against a model', async () => {
  const { state, gate } = computer();
  state.wrong = { opus: ['It could read a file.'] };
  const g = gate();
  await assert.rejects(g.ready('claude', ['opus']));
  await g.ready('claude', ['haiku']);
  assert.match(g.refusal('claude', 'opus') ?? '', /2\.1\.340 with opus/);
  Object.assign(state, { file: 'b', version: '2.1.341 (Claude Code)' });
  await g.ready('claude', ['haiku']);
  assert.equal(g.refusal('claude', 'opus'), undefined);
});

test('a Codex turn gets the list of models that was checked, and always a named model', async () => {
  const { state, checked, gate } = computer();
  const list = (id: string, first: string): ModelList => ({ id, first, args: ['-c', `list=${id}`] });
  const g = gate();
  const agent = new FakeAgent('A');
  const got: unknown[] = [];
  agent.during = (turn) => void got.push(turn.args);
  const send = (model: string) => g.guard(agent, 'codex', model).send('Hi', { signal: new AbortController().signal });

  state.list = list('L1', 'sol');
  for (const model of ['', 'sol', 'luna']) await send(model);
  assert.deepEqual(checked.splice(0), [['codex', 'sol', '-c', 'list=L1'], ['codex', 'luna', '-c', 'list=L1']], 'a blank one is the first on the list');
  assert.deepEqual(got.splice(0), [['-c', 'list=L1', '-m', 'sol'], ['-c', 'list=L1'], ['-c', 'list=L1']]);

  state.list = list('L2', 'terra'); // it changed online
  for (const model of ['', '']) await send(model);
  assert.deepEqual(checked.splice(0), [['codex', 'terra', '-c', 'list=L2']]);
  assert.deepEqual(got.splice(0), [['-c', 'list=L2', '-m', 'terra'], ['-c', 'list=L2', '-m', 'terra']]);

  state.list = list('L3', 'nova');
  state.wrong = { nova: ['It could open a web page.'] };
  await assert.rejects(send(''), /with nova didn't pass/);
  assert.match(g.refusal('codex', '') ?? '', /with nova didn't pass/);
  assert.deepEqual(got, []);
});

test("Codex's list of models is kept in a file: always whole, and not for ever", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'geotalk-gate-'));
  const json = (first: string) => JSON.stringify({ models: [{ slug: 'hidden', visibility: 'hide', priority: 0 }, { slug: 'other', visibility: 'list', priority: 2 }, { slug: first, visibility: 'list', priority: 1 }] });
  const fileOf = ({ args }: ModelList) => JSON.parse(args[1].slice('model_catalog_json='.length)) as string;
  const a = await saveModelList(json('sol'), dir);
  assert.deepEqual([a.first, readFileSync(fileOf(a), 'utf8')], ['sol', json('sol')]);
  writeFileSync(fileOf(a), json('sol').slice(0, 20)); // geotalk was ended while writing it
  assert.deepEqual(await saveModelList(json('sol'), dir), a);
  assert.equal(readFileSync(fileOf(a), 'utf8'), json('sol'));
  const b = await saveModelList(json('terra'), dir);
  assert.equal(existsSync(fileOf(a)), true, 'another room may just be starting with it');
  const daysAgo = Date.now() / 1000 - 3 * 86_400;
  utimesSync(fileOf(a), daysAgo, daysAgo);
  const c = await saveModelList(json('luna'), dir);
  assert.deepEqual([a, b, c].map((list) => existsSync(fileOf(list))), [false, true, true]);
  for (const none of [null, 'an error', '{}', '{"models":[]}']) await assert.rejects(saveModelList(none, dir), /Codex didn't list its models/);
});

test('a program that is gone or does not run gets no turn', async () => {
  const { state, checked, gate } = computer();
  const g = gate();
  state.version = null;
  await assert.rejects(g.ready('claude', ['']), /Claude Code doesn't run any more\. Restart geotalk/);
  state.file = null;
  await assert.rejects(g.ready('claude', ['']), /isn't where it was, probably because it was updated\. Restart geotalk/);
  assert.deepEqual(checked, []);
});

test('Stop works while a turn waits for its check, and so does stopping geotalk', async () => {
  const { state, gate } = computer();
  state.slow = 'check';
  const g = gate();
  const controller = new AbortController();
  const agent: Agent = new FakeAgent('A');
  const turn = g.guard(agent, 'codex', '').send('Hi', { signal: controller.signal });
  controller.abort();
  await assert.rejects(turn, AbortedError);
  await assert.rejects(g.guard(agent, 'codex', '').send('Hi', { signal: AbortSignal.abort() }), AbortedError);
  const waiting = g.ready('codex', ['']);
  let over = false;
  waiting.catch(() => (over = true));
  await g.stop();
  assert.equal(over, true, 'geotalk can end now: no check is left running');
  await assert.rejects(waiting, AbortedError);
  await assert.rejects(g.ready('claude', ['']), AbortedError, 'and no other one starts');

  Object.assign(state, { slow: 'find', begun: false });
  const other = gate();
  const looking = other.ready('codex', ['']);
  await until(() => state.begun);
  await other.stop();
  await assert.rejects(looking, AbortedError, "a lookup ends too, and doesn't pass for a missing program");
});

test("the real side: a file that isn't there, and one that isn't a program", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'geotalk-gate-'));
  const file = join(dir, 'claude.exe');
  const programs = realPrograms({ claude: file, codex: file }, dir);
  const { signal } = new AbortController();
  assert.equal(await programs.find('claude', signal), null);
  assert.equal(await programs.find('codex', signal), null);
  writeFileSync(file, 'x');
  assert.match((await programs.find('claude', signal))?.file ?? '', /^1 \d/);
  assert.equal(await programs.version('claude', signal), null);
  await assert.rejects(programs.find('codex', signal), /Codex didn't list its models/, 'without the list, no earlier check counts');
});
