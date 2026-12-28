import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse, remove } from '../src/jsonc.js';
import { folders, KEY, run } from './helpers.js';

const FAKE = fileURLToPath(new URL('./fake-agent.js', import.meta.url));
const SKILL = readFileSync(new URL('../skill/SKILL.md', import.meta.url), 'utf8');
const URL_ = 'https://mcp.litescrape.com/mcp';
const SHARED = '.agents/skills/litescrape/SKILL.md';
const CLAUDE = '.claude/skills/litescrape/SKILL.md';
// The program of each agent, and where its servers are.
const AGENTS = {
  'claude-code': ['claude', '.claude.json', 'mcpServers'],
  codex: ['codex', '.codex/config.json', 'mcp_servers'],
  gemini: ['gemini', '.gemini/settings.json', 'mcpServers'],
  opencode: ['opencode', 'opencode/opencode.jsonc', 'mcp'],
  pi: ['pi', '.pi/agent/mcp.json', 'mcpServers'],
};
const ALL = Object.keys(AGENTS);

const inHome = (path) => join(folders.home, path);
const home = (path) => readFileSync(inHome(path), 'utf8');
const put = (path, text) => {
  mkdirSync(dirname(inHome(path)), { recursive: true });
  writeFileSync(inHome(path), text);
};
const bin = () => join(folders.root, 'bin');

/** Puts an agent's program on the PATH. */
function install(...clients) {
  mkdirSync(bin(), { recursive: true });
  for (const client of clients) {
    const [name] = AGENTS[client];
    const windows = process.platform === 'win32';
    const file = join(bin(), windows ? `${name}.cmd` : name);
    const start = `"${process.execPath}" "${FAKE}" ${name}`;
    writeFileSync(file, windows ? `@${start} %*\r\n` : `#!/bin/sh\nexec ${start} "$@"\n`);
    chmodSync(file, 0o755);
  }
}
const setup = (args, env) => {
  const PATH = [
    bin(),
    ...(process.platform === 'win32' ? [join(process.env.SystemRoot, 'System32')] : ['/usr/bin', '/bin']),
  ].join(delimiter);
  return run(['setup', ...args], { env: { PATH, Path: PATH, LITESCRAPE_API_KEY: KEY, ...env } });
};
async function works(args, env) {
  const { code, out, stdout } = await setup(args, env);
  assert.equal(code, 0, out);
  assert.ok(!out.includes(KEY));
  return args.includes('--json') ? JSON.parse(stdout) : out;
}
const status = async (client) => (await works(['status', '--json', '--client', client])).agents[0];
const serverOf = (client) => parse(home(AGENTS[client][1]))[AGENTS[client][2]].litescrape;
/** Every file in the home folder with its text, to see that nothing else changed. */
const everything = () =>
  Object.fromEntries(
    readdirSync(folders.home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name !== 'agent-calls')
      .map((entry) => join(entry.parentPath ?? entry.path, entry.name))
      .map((file) => [file, readFileSync(file, 'utf8')]),
  );

for (const client of ALL) {
  test(`${client}: found, set up, set up again, shown and undone`, async () => {
    assert.equal((await status(client)).detected, false);
    install(client);
    assert.equal((await status(client)).detected, true);
    const skill = client === 'claude-code' ? CLAUDE : SHARED;

    await works(['--mcp', '--yes']);
    assert.equal(home(skill), SKILL);
    const server = serverOf(client);
    assert.equal(server.url, URL_);
    assert.equal(server.headers, undefined);
    const after = await status(client);
    assert.deepEqual([after.skill.state, after.mcp.state], ['installed', 'added']);

    const files = everything();
    assert.equal((await works(['--mcp', '--yes', '--json'])).changed, false);
    assert.deepEqual(everything(), files);

    await works(['undo', '--yes']);
    assert.ok(!existsSync(inHome(skill)) && !existsSync(inHome(skill.split('/')[0])));
    assert.equal(serverOf(client), undefined);
    assert.match(await works(['undo', '--yes']), /added nothing/);
  });

  test(`${client}: an existing "litescrape" server is left alone`, async () => {
    install(client);
    const [, file, group] = AGENTS[client];
    const mine = JSON.stringify({ [group]: { litescrape: { url: 'https://mine.example' } } });
    put(file, mine);
    assert.match(
      await works(['--mcp', '--yes']),
      /already has an MCP server called "litescrape" \(https:\/\/mine\.example\)/,
    );
    await works(['undo', '--yes']);
    assert.equal(home(file), mine);
  });

  test(`${client}: --mcp-key names the variable and never writes the key`, async () => {
    install(client);
    await works(['--mcp', '--yes']);
    await works(['--mcp-key', '--yes']);
    assert.match(JSON.stringify(serverOf(client)), /LITESCRAPE_API_KEY/);
    assert.ok(!Object.values(everything()).some((text) => text.includes(KEY)));
    assert.ok(!home('agent-calls').includes(KEY));
    const files = everything();
    assert.equal((await works(['--mcp-key', '--yes', '--json'])).changed, false);
    assert.deepEqual(everything(), files);
  });
}

test('agents are found by their own settings, never by a folder that others use too', async () => {
  const found = async () =>
    (await works(['status', '--json'])).agents.filter((agent) => agent.detected).map((agent) => agent.client);
  mkdirSync(inHome('.gemini'));
  mkdirSync(inHome('.agents/skills'), { recursive: true });
  assert.deepEqual(await found(), []);
  assert.equal((await setup(['--yes'])).code, 2);
  put('.gemini/settings.json', '{}');
  assert.deepEqual(await found(), ['gemini']);
  for (const folder of ['.claude', '.codex', 'opencode', '.pi/agent']) mkdirSync(inHome(folder), { recursive: true });
  assert.deepEqual(await found(), ALL);
});

test('the shared skill stays until the last agent that uses it is undone', async () => {
  await works(['--client', 'codex,pi', '--yes']);
  await works(['--client', 'gemini', '--yes']);
  assert.match(await works(['undo', '--client', 'codex,gemini', '--yes']), /Pi still uses it/);
  assert.equal(home(SHARED), SKILL);
  assert.equal((await status('codex')).skill.state, 'installed for other agents');
  await works(['undo', '--client', 'pi', '--yes']);
  assert.ok(!existsSync(inHome('.agents')));
});

test('both copies of the skill are the same, and CLAUDE_CONFIG_DIR is used', async () => {
  const elsewhere = join(folders.root, 'claude config');
  await works(['--client', 'claude-code,opencode', '--yes'], { CLAUDE_CONFIG_DIR: elsewhere });
  assert.equal(readFileSync(join(elsewhere, 'skills', 'litescrape', 'SKILL.md'), 'utf8'), home(SHARED));
  assert.ok(!existsSync(inHome('.claude')));
});

test('a skill that setup did not make, or that was edited, is never changed or deleted', async () => {
  put(SHARED, 'mine');
  assert.match(await works(['--client', 'codex', '--yes']), /not made by setup/);
  await works(['undo', '--yes']);
  assert.equal(home(SHARED), 'mine');
  rmSync(inHome(SHARED));
  await works(['--client', 'codex', '--yes']);
  put(SHARED, `${SKILL}more`);
  assert.match(await works(['--client', 'codex', '--yes']), /edited/);
  await works(['undo', '--yes']);
  assert.equal(home(SHARED), `${SKILL}more`);
});

test('--project puts the skill in the project, and is undone by itself', async () => {
  await works(['--client', 'claude-code,codex', '--project', '--yes']);
  const files = [CLAUDE, SHARED].map((file) => join(folders.project, file));
  for (const file of files) assert.equal(readFileSync(file, 'utf8'), SKILL);
  assert.ok(!existsSync(inHome('.agents')) && !existsSync(inHome('.claude')));
  assert.match(await works(['undo', '--yes']), /added nothing/);
  await works(['undo', '--project', '--yes']);
  assert.deepEqual(readdirSync(folders.project), []);
});

test('--dry-run changes nothing, and without a terminal a yes is needed', async () => {
  install('codex', 'pi');
  const plan = await works(['--mcp', '--dry-run']);
  assert.match(plan, /Write the skill: .*SKILL\.md \(Codex, Pi\)/);
  assert.match(plan, /run codex mcp add litescrape --url https:\/\/mcp\.litescrape\.com\/mcp/);
  assert.match(plan, /run pi mcp add litescrape --url/);
  const { code, out } = await setup(['--mcp']);
  assert.equal(code, 2);
  assert.match(out, /SKILL\.md[^]*Next: litescrape setup --mcp --yes/);
  assert.deepEqual(everything(), {});
  assert.equal((await setup(['--client', 'codex,emacs'])).code, 2);
});

test('an agent whose command is missing or too old gets steps to do by hand', async () => {
  const missing = await works(['--client', 'gemini', '--mcp', '--yes']);
  assert.match(missing, /"gemini" is missing[^]*run: gemini mcp add --scope user/);
  install('pi');
  const old = await works(['--client', 'pi', '--mcp', '--yes'], { OLD_AGENT: '1' });
  assert.match(old, /too old[^]*pi mcp add litescrape --url/);
  assert.ok(
    !home('agent-calls')
      .split('\n')
      .some((line) => /^pi mcp add (?!--help)/.test(line)),
  );
});

test('a server that was changed after setup is left alone by undo', async () => {
  install('pi');
  await works(['--mcp', '--yes']);
  put('.pi/agent/mcp.json', '{"mcpServers":{"litescrape":{"url":"https://changed.example"}}}');
  assert.match(await works(['undo', '--yes']), /was changed after setup/);
  assert.equal(serverOf('pi').url, 'https://changed.example');
});

test('settings that cannot be read are left alone, with steps to do by hand', async () => {
  install('pi');
  put('.pi/agent/mcp.json', '{ "mcpServers": ');
  assert.match(await works(['--client', 'pi', '--mcp', '--yes']), /could not be read[^]*run: pi mcp add/);
  assert.equal(home('.pi/agent/mcp.json'), '{ "mcpServers": ');
});

test('removing a server from a config keeps comments, layout and other settings', () => {
  const ours = '"litescrape": { "url": "x", "headers": { "a": "}" } }';
  const files = [
    ['{"mcp":{OURS}}', '{"mcp":{}}'],
    ['{"mcp":{\n  "a": 1,\n  OURS\n}}', '{"mcp":{\n  "a": 1\n}}'],
    [
      '{\n  // mine, "mcp": {\n  "theme": "a // b, }", /* x */\n  "mcp": {\n    OURS,\n    "other": { "url": "x", }, // note\n  },\n}\n',
      '{\n  // mine, "mcp": {\n  "theme": "a // b, }", /* x */\n  "mcp": {\n    "other": { "url": "x", }, // note\n  },\n}\n',
    ],
    [
      '{\r\n    "mcp": {\r\n        OURS,\r\n        "other": ["{", "\\"}"]\r\n    },\r\n    "b": 1\r\n}\r\n',
      '{\r\n    "mcp": {\r\n        "other": ["{", "\\"}"]\r\n    },\r\n    "b": 1\r\n}\r\n',
    ],
    ['{\n  "mcp": {\n    OURS\n    // nothing else yet\n  }\n}\n', '{\n  "mcp": {\n    // nothing else yet\n  }\n}\n'],
  ];
  for (const [before, after] of files) assert.equal(remove(before.replace('OURS', ours), 'mcp', 'litescrape'), after);
});
