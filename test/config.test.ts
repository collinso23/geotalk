// Choosing which Codex to run. Every path and version here is made up: the
// fake lookup never touches the disk, PowerShell or a real CLI.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { argOverrides, compareVersions, describeAgents, findCodex, parseCodexModels, PROJECT_ROOT, type CodexLookup, type Config } from '../src/config.ts';

const STORE = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1212.5555.0_x64__fake\\app\\resources\\codex.exe';
const OLD_A = 'C:\\Users\\you\\AppData\\Local\\OpenAI\\Codex\\bin\\aaaa\\codex.exe';
const OLD_B = 'C:\\Users\\you\\AppData\\Local\\OpenAI\\Codex\\bin\\bbbb\\codex.exe';
const ON_PATH = 'C:\\tools\\codex.exe';

/** A lookup that reports the given paths. A path's version is its value in `versions`; missing means it didn't run. */
function fake(found: { store?: string[]; path?: string[]; appFolder?: string[] }, versions: Record<string, string>) {
  const versionChecks: string[] = [];
  const look: CodexLookup = {
    storeApp: () => found.store ?? [],
    onPath: () => found.path ?? [],
    appFolder: () => found.appFolder ?? [],
    version: (exe) => {
      versionChecks.push(exe);
      return versions[exe] ?? null;
    },
  };
  return { look, versionChecks };
}

test("the Store app's Codex is preferred over the older app folder and PATH", () => {
  const { look } = fake(
    { store: [STORE], path: [ON_PATH], appFolder: [OLD_A] },
    { [STORE]: 'codex-cli 0.178.0-alpha.5', [ON_PATH]: 'codex-cli 0.170.0', [OLD_A]: 'codex-cli 0.166.0-alpha.5.1' },
  );
  const { chosen, candidates } = findCodex(undefined, look);
  assert.deepEqual(chosen, { path: STORE, source: 'store', version: 'codex-cli 0.178.0-alpha.5' });
  assert.deepEqual(candidates.map((c) => c.source), ['store', 'path', 'app-folder']);
});

test('the Store app wins even when a fallback reports a newer version', () => {
  const { look } = fake({ store: [STORE], path: [ON_PATH] }, { [STORE]: 'codex-cli 0.178.0-alpha.5', [ON_PATH]: 'codex-cli 0.180.0' });
  assert.equal(findCodex(undefined, look).chosen?.path, STORE);
});

test("without a working Store app, the newest fallback by version is used, whatever the folders' order", () => {
  // OLD_A is listed first (as if its folder were newer) but holds the older build.
  const { look } = fake(
    { store: [STORE], path: [ON_PATH], appFolder: [OLD_A, OLD_B] },
    { [ON_PATH]: 'codex-cli 0.9.0', [OLD_A]: 'codex-cli 0.166.0-alpha.5.1', [OLD_B]: 'codex-cli 0.178.0-alpha.5' },
  );
  const { chosen, candidates } = findCodex(undefined, look);
  assert.deepEqual(chosen, { path: OLD_B, source: 'app-folder', version: 'codex-cli 0.178.0-alpha.5' });
  assert.equal(candidates.find((c) => c.source === 'store')?.version, null, 'the Store copy is still listed, as not run');
});

test('with no Store app installed, PATH and the older app folder still work', () => {
  const { look } = fake({ path: [ON_PATH], appFolder: [OLD_A] }, { [ON_PATH]: 'codex-cli 0.10.0', [OLD_A]: 'codex-cli 0.9.0' });
  assert.equal(findCodex(undefined, look).chosen?.path, ON_PATH);
});

test('a tie between fallbacks goes to the one checked first (PATH before the older app folder)', () => {
  const { look } = fake({ path: [ON_PATH], appFolder: [OLD_A] }, { [ON_PATH]: 'codex-cli 0.178.0', [OLD_A]: 'codex-cli 0.178.0' });
  assert.equal(findCodex(undefined, look).chosen?.path, ON_PATH);
});

test('a codexPath from geotalk.config.json is used as is, and nothing else is looked up', () => {
  const custom = 'D:\\my\\codex.exe';
  const nothingElse = () => {
    throw new Error('should not search when codexPath is set');
  };
  const { look, versionChecks } = fake({}, { [custom]: 'codex-cli 0.100.0' });
  Object.assign(look, { storeApp: nothingElse, onPath: nothingElse, appFolder: nothingElse });
  const result = findCodex(custom, look);
  assert.deepEqual(result.chosen, { path: custom, source: 'config', version: 'codex-cli 0.100.0' });
  assert.deepEqual(versionChecks, [custom]);
});

test("a codexPath from the config file is kept even if it doesn't run (no silent fallback)", () => {
  const { look } = fake({ store: [STORE] }, { [STORE]: 'codex-cli 0.178.0-alpha.5' });
  const result = findCodex('D:\\missing\\codex.exe', look);
  assert.deepEqual(result.chosen, { path: 'D:\\missing\\codex.exe', source: 'config', version: null });
});

test('nothing found, or nothing that runs, means no Codex', () => {
  assert.equal(findCodex(undefined, fake({}, {}).look).chosen, null);
  const { chosen, candidates } = findCodex(undefined, fake({ store: [STORE], appFolder: [OLD_A] }, {}).look);
  assert.equal(chosen, null);
  assert.equal(candidates.length, 2);
});

test('the same file found in two places is checked once', () => {
  const { look, versionChecks } = fake({ path: [OLD_A], appFolder: [OLD_A.toUpperCase()] }, { [OLD_A]: 'codex-cli 0.166.0' });
  const { candidates } = findCodex(undefined, look);
  if (process.platform === 'win32') {
    assert.equal(candidates.length, 1);
    assert.deepEqual(versionChecks, [OLD_A]);
  } else {
    assert.equal(candidates.length, 2); // other systems tell upper and lower case apart
  }
});

test('versions compare number by number, and a release comes after its pre-releases', () => {
  const ordered = [
    'no version here',
    'codex-cli 0.9.0',
    'codex-cli 0.10.0',
    'codex-cli 0.166.0-alpha.5.1',
    'codex-cli 0.178.0-alpha.5',
    'codex-cli 0.178.0-alpha.10',
    'codex-cli 0.178.0-beta',
    'codex-cli 0.178.0',
    'codex-cli 0.178.1',
  ];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.ok(compareVersions(ordered[i], ordered[i + 1]) < 0, `${ordered[i]} < ${ordered[i + 1]}`);
    assert.ok(compareVersions(ordered[i + 1], ordered[i]) > 0, `${ordered[i + 1]} > ${ordered[i]}`);
  }
  assert.equal(compareVersions('codex-cli 0.178.0-alpha.5', 'codex 0.178.0-alpha.5'), 0);
  assert.equal(compareVersions(null, null), 0);
});

test('--test has its own port and runs folder, which --port and --runs still override', () => {
  assert.deepEqual(argOverrides([]), {});
  assert.deepEqual(argOverrides(['--test']), { port: 4318, runsDir: join(PROJECT_ROOT, 'runs', 'test-board') });
  assert.deepEqual(argOverrides(['--port', '5000', '--runs', 'elsewhere', '--test']), { port: 5000, runsDir: 'elsewhere' });
});

test("an agent that isn't there says why, and Codex names a file of yours that it would read", (t) => {
  const home = mkdtempSync(join(tmpdir(), 'geotalk-codex-home-'));
  const before = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => {
    if (before === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = before;
    rmSync(home, { recursive: true, force: true });
  });
  const chosen = { path: join(home, 'codex.exe'), source: 'path', version: 'codex-cli 1.0.0' }; // made up: no list of models
  const [claude, codex] = describeAgents({ claudePath: null, codexPath: chosen.path, codexSearch: { chosen, candidates: [chosen] } } as unknown as Config);
  assert.equal(claude.available, false);
  assert.match(claude.problem ?? '', /^Claude Code was not found/);
  assert.deepEqual([codex.available, codex.problem, codex.warning], [true, undefined, undefined]);
  writeFileSync(join(home, 'AGENTS.md'), 'x'); // looked up each time, so also after geotalk has started
  assert.match(codex.warning ?? '', /AGENTS\.md\. Geotalk can't leave them out/);
});

test("Codex's model list keeps the models its picker shows, in its order, by exact name", () => {
  // Shaped like `codex debug models` output (0.178), cut down to the fields read.
  const json = JSON.stringify({
    models: [
      { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.', visibility: 'list', priority: 9 },
      { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', priority: 4 },
      { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', description: 'Our most capable and intuitive model.', visibility: 'list', priority: 1 },
      { slug: 'no-display-name', visibility: 'list', priority: 20 },
      { display_name: 'No slug', visibility: 'list', priority: 0 },
    ],
  });
  assert.deepEqual(parseCodexModels(json), [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', description: 'Our most capable and intuitive model.' },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna', description: 'Fast and affordable model for easier tasks.' },
    { id: 'no-display-name', label: 'no-display-name' },
  ]);
  assert.deepEqual(parseCodexModels('{"something":"else"}'), []);
});
