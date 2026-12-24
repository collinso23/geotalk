// Connect and Disconnect with a fake command runner and settings in a
// temporary folder. Nothing here touches your real Claude Code or Codex settings.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { Installer, mayConnect, settingsFiles, withTimeout, type RunResult } from '../src/install.ts';

const NODE = resolve('/tools/node.exe');
const SCRIPT = resolve('/geo talk/src/mcp.ts');
const OK: RunResult = { code: 0, stdout: '', stderr: '' };

/** Stand-ins for `claude mcp` and `codex mcp` that keep their entries the way the real ones do. */
function make(o: { port?: number; fail?: RegExp } = {}, dir = mkdtempSync(join(tmpdir(), 'geotalk-install-'))) {
  const claudeFile = join(dir, '.claude.json');
  const codexFile = join(dir, 'config.toml');
  const calls: { exe: string; args: string[]; cwd?: string }[] = [];
  const readClaude = () => (existsSync(claudeFile) ? JSON.parse(readFileSync(claudeFile, 'utf8')) : {});
  const run = async (exe: string, args: string[], cwd?: string): Promise<RunResult> => {
    calls.push({ exe, args, cwd });
    if (o.fail?.test(args.join(' '))) return { code: 1, stdout: '', stderr: 'settings are locked' };
    if (exe === 'claude') {
      const data = readClaude();
      const holder = args[3] === 'user' ? data : ((data.projects ??= {})[(cwd as string).replaceAll('\\', '/')] ??= {});
      const servers = (holder.mcpServers ??= {});
      if (args[1] === 'add') {
        if (servers.geotalk) return { code: 1, stdout: '', stderr: 'MCP server geotalk already exists' };
        servers.geotalk = { type: 'stdio', command: args[6], args: args.slice(7), env: {} };
      } else if (!servers.geotalk) return { code: 1, stdout: '', stderr: 'No MCP server named geotalk' };
      else delete servers.geotalk;
      writeFileSync(claudeFile, JSON.stringify(data));
      return OK;
    }
    const toml = existsSync(codexFile) ? readFileSync(codexFile, 'utf8') : '';
    const section = /\[mcp_servers\.geotalk\]\r?\n(?:(?!\[).*(?:\r?\n|$))*/;
    if (args[1] === 'get') {
      const m = section.exec(toml);
      if (!m) return { code: 1, stdout: '', stderr: "Error: No MCP server named 'geotalk' found." };
      const value = (key: string) => new RegExp(`^${key} = (.*)$`, 'm').exec(m[0])?.[1];
      return { ...OK, stdout: JSON.stringify({ name: 'geotalk', enabled: true, transport: { type: 'stdio', command: JSON.parse(value('command')!), args: JSON.parse(value('args')!) }, tool_timeout_sec: value('tool_timeout_sec') ? Number(value('tool_timeout_sec')) : null }) };
    }
    const without = toml.replace(section, '');
    writeFileSync(codexFile, args[1] === 'remove' ? without : `${without}[mcp_servers.geotalk]\ncommand = ${JSON.stringify(args[4])}\nargs = ${JSON.stringify(args.slice(5))}\n`);
    return OK;
  };
  const installer = new Installer({ paths: { claude: 'claude', codex: 'codex' }, port: o.port ?? 4317, node: NODE, script: SCRIPT, claudeFile, codexFile, run });
  return { installer, calls, dir, claudeFile, codexFile, readClaude };
}

const ENTRY = (app: string) => [SCRIPT, '--as', app, '--port', '4317', '--max-wait', '3500'];

test('Claude Code: connect for all projects, then disconnect', async () => {
  const { installer, calls } = make();
  assert.deepEqual((await installer.status('claude')).places, []);
  assert.deepEqual((await installer.connect('claude', { scope: 'user' })).places, [{ scope: 'user', state: 'ready' }]);
  assert.deepEqual(calls, [{ exe: 'claude', args: ['mcp', 'add', '--scope', 'user', 'geotalk', '--', NODE, ...ENTRY('claude')], cwd: undefined }]);
  assert.deepEqual((await installer.disconnect('claude', { scope: 'user' })).places, []);
  assert.deepEqual(calls.at(-1)?.args, ['mcp', 'remove', '--scope', 'user', 'geotalk']);
});

test('Claude Code: one folder only, run from that folder', async () => {
  const { installer, calls, dir } = make();
  const folder = join(dir, 'my project');
  mkdirSync(folder);
  const setup = await installer.connect('claude', { scope: 'local', folder });
  assert.deepEqual(setup.places.map((p) => [p.scope, resolve(p.folder!), p.state]), [['local', folder, 'ready']]);
  assert.deepEqual([calls[0].args.slice(0, 5), calls[0].cwd], [['mcp', 'add', '--scope', 'local', 'geotalk'], folder]);
  assert.deepEqual(readdirSync(folder), [], 'nothing is written in the folder');
});

test('an entry that starts another geotalk needs reconnecting, and connecting replaces it', async () => {
  const old = make({ port: 4000 });
  await old.installer.connect('claude', { scope: 'user' });
  await old.installer.connect('codex', { scope: 'user' });
  const { installer, calls } = make({}, old.dir);
  assert.deepEqual((await installer.status('claude')).places, [{ scope: 'user', state: 'different' }]);
  assert.deepEqual((await installer.status('codex')).places, [{ scope: 'user', state: 'different' }]);
  assert.equal((await installer.connect('claude', { scope: 'user' })).places[0].state, 'ready');
  assert.deepEqual(calls.filter((c) => c.exe === 'claude').map((c) => c.args[1]), ['remove', 'add']);
  assert.equal((await installer.connect('codex', { scope: 'user' })).places[0].state, 'ready');
});

test("Codex: the timeout goes into geotalk's own section and nothing else changes", async () => {
  const { installer, codexFile, dir } = make();
  const before = '# mine\nmodel = "gpt-6-luna"\n\n[mcp_servers.other]\ncommand = "x"\ntool_timeout_sec = 5\n\n';
  writeFileSync(codexFile, before);
  assert.equal((await installer.connect('codex', { scope: 'user' })).places[0].state, 'ready');
  const after = readFileSync(codexFile, 'utf8');
  assert.ok(after.startsWith(before));
  assert.match(after.slice(before.length), /^\[mcp_servers\.geotalk\]\ntool_timeout_sec = 3600\ncommand = /);
  assert.ok(!readdirSync(dir).some((f) => f.includes('tmp')));
  await installer.disconnect('codex', { scope: 'user' });
  assert.equal(readFileSync(codexFile, 'utf8'), before);
  await assert.rejects(installer.connect('codex', { scope: 'local', folder: dir }), /only connect geotalk for all projects/);
});

test('the timeout line fits different ways of writing the file', () => {
  assert.equal(withTimeout('[a]\nx = 1\n'), null);
  assert.equal(withTimeout('[mcp_servers.geotalk]'), '[mcp_servers.geotalk]\ntool_timeout_sec = 3600\n');
  assert.equal(withTimeout('[mcp_servers."geotalk"] # hi\r\ncommand = "n"\r\n[b]\r\n'), '[mcp_servers."geotalk"] # hi\r\ntool_timeout_sec = 3600\r\ncommand = "n"\r\n[b]\r\n');
  assert.equal(withTimeout('[mcp_servers.geotalk]\ntool_timeout_sec = 60\n[mcp_servers.z]\ntool_timeout_sec = 9\n'), '[mcp_servers.geotalk]\ntool_timeout_sec = 3600\n[mcp_servers.z]\ntool_timeout_sec = 9\n');
  assert.equal(withTimeout('[mcp_servers.geotalk]\nargs = ["a"]\n\n[mcp_servers.geotalk.env]\nA = "1"\n'), '[mcp_servers.geotalk]\ntool_timeout_sec = 3600\nargs = ["a"]\n\n[mcp_servers.geotalk.env]\nA = "1"\n');
});

test('the preview shows the exact command and changes nothing', () => {
  const { installer, calls, dir } = make();
  const p = installer.preview('codex', 'connect', { scope: 'user' });
  assert.equal(p.commands[0], `& 'codex' mcp add geotalk '--' ${NODE} '${SCRIPT}' --as codex --port 4317 --max-wait 3500`);
  assert.equal(p.line, 'tool_timeout_sec = 3600');
  assert.equal(installer.preview('claude', 'disconnect', { scope: 'local', folder: dir }).folder, resolve(dir));
  assert.deepEqual(calls, []);
});

test('bad folders are refused before anything runs', async () => {
  const { installer, calls, dir } = make();
  for (const folder of [undefined, '', 'relative/path', '..', join(dir, 'missing'), `${dir}\u0000x`]) {
    await assert.rejects(installer.connect('claude', { scope: 'local', folder }), /folder/, String(folder));
  }
  await assert.rejects(installer.connect('claude', { scope: 'project' as never }), /all projects or one folder/);
  assert.deepEqual(calls, []);
});

test('failures are reported, and a half-made Codex entry is taken back', async () => {
  const locked = make({ fail: /mcp add/ });
  await assert.rejects(locked.installer.connect('claude', { scope: 'user' }), /Claude Code refused the change: settings are locked/);
  assert.equal((await locked.installer.status('codex')).error, undefined);
  const broken = make({ fail: /mcp get/ });
  assert.match((await broken.installer.status('codex')).error ?? '', /settings are locked/);
  const bad = make();
  writeFileSync(bad.claudeFile, '{ not json');
  assert.match((await bad.installer.status('claude')).error ?? '', /valid JSON/);
  await assert.rejects(bad.installer.connect('claude', { scope: 'user' }), /valid JSON/);
  assert.deepEqual(bad.calls, [], 'an unreadable settings file is left alone');
  const none = new Installer({ paths: { claude: null, codex: null }, port: 1, node: NODE, script: SCRIPT, claudeFile: bad.claudeFile, codexFile: bad.codexFile, run: async () => OK });
  await assert.rejects(none.connect('codex', { scope: 'user' }), /Codex was not found/);
});

test("the test board may change the apps' settings only when both point to other folders", () => {
  assert.equal(mayConnect(false, {}), true, 'the main board always may');
  for (const env of [{}, { CLAUDE_CONFIG_DIR: 'C:/c' }, { CODEX_HOME: 'C:/x' }, { CLAUDE_CONFIG_DIR: '', CODEX_HOME: 'C:/x' }]) assert.equal(mayConnect(true, env), false, JSON.stringify(env));
  assert.equal(mayConnect(true, { CLAUDE_CONFIG_DIR: 'C:/c', CODEX_HOME: 'C:/x' }), true);
});

test('settings files follow the variables the apps themselves use', () => {
  const s = settingsFiles({ CLAUDE_CONFIG_DIR: 'C:/c', CODEX_HOME: 'C:/x' });
  assert.deepEqual([s.claudeFile, s.codexFile], [join('C:/c', '.claude.json'), join('C:/x', 'config.toml')]);
});
