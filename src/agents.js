import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { parse } from './jsonc.js';

export const SERVER = 'litescrape';
export const MCP_URL = 'https://mcp.litescrape.com/mcp';
export const KEY_NAME = 'LITESCRAPE_API_KEY';

const home = (...parts) => join(homedir(), ...parts);
const setting = (name, ...fallback) => process.env[name] || home(...fallback);
const claude = setting('CLAUDE_CONFIG_DIR', '.claude');
const pi = setting('PI_CODING_AGENT_DIR', '.pi', 'agent');
const opencode = join(setting('XDG_CONFIG_HOME', '.config'), 'opencode');
const bearer = (reference) => `Authorization: Bearer ${reference}`;

/**
 * The agents. To support another one, add an entry:
 *   command   its program
 *   traces    files and folders that only this agent makes
 *   skills    its own skill folder, if it does not read the shared ~/.agents/skills
 *   configs   where its servers are, and `group`, their name in there; or `get`, a command that prints one as JSON
 *   add       arguments that add our server. `keyed` makes it send the key it finds in its environment.
 *   needs     what `mcp add --help` must mention for `add` to work; older versions differ
 *   remove    arguments that remove it. Without them, its line is taken out of the config.
 */
export const AGENTS = {
  'claude-code': {
    name: 'Claude Code',
    command: 'claude',
    traces: [claude],
    skills: { user: join(claude, 'skills'), project: '.claude/skills' },
    configs: [process.env.CLAUDE_CONFIG_DIR ? join(claude, '.claude.json') : home('.claude.json')],
    group: 'mcpServers',
    needs: '--transport',
    add: (keyed) => [
      '--scope',
      'user',
      '--transport',
      'http',
      SERVER,
      MCP_URL,
      ...(keyed ? ['--header', bearer(`\${${KEY_NAME}}`)] : []),
    ],
    remove: ['--scope', 'user', SERVER],
  },
  codex: {
    name: 'Codex',
    command: 'codex',
    traces: [setting('CODEX_HOME', '.codex')],
    get: ['mcp', 'get', SERVER, '--json'],
    needs: '--url',
    add: (keyed) => [SERVER, '--url', MCP_URL, ...(keyed ? ['--bearer-token-env-var', KEY_NAME] : [])],
    remove: [SERVER],
  },
  gemini: {
    name: 'Gemini CLI',
    command: 'gemini',
    // Not ~/.gemini: other programs make that folder too.
    traces: [home('.gemini', 'settings.json')],
    configs: [home('.gemini', 'settings.json')],
    group: 'mcpServers',
    needs: '--scope',
    add: (keyed) => [
      '--scope',
      'user',
      '--transport',
      'http',
      SERVER,
      MCP_URL,
      ...(keyed ? ['--header', bearer(`$${KEY_NAME}`)] : []),
    ],
    remove: ['--scope', 'user', SERVER],
    note: 'Gemini CLI turns all MCP servers off in folders you have not trusted. Trust a project there yourself if you want it to use Litescrape over MCP.',
  },
  opencode: {
    name: 'OpenCode',
    command: 'opencode',
    traces: [opencode],
    configs: ['opencode.jsonc', 'opencode.json', 'config.json'].map((file) => join(opencode, file)),
    group: 'mcp',
    needs: '--url',
    add: (keyed) => [
      SERVER,
      '--url',
      MCP_URL,
      ...(keyed ? ['--header', `Authorization=Bearer {env:${KEY_NAME}}`] : []),
    ],
  },
  pi: {
    name: 'Pi',
    command: 'pi',
    traces: [pi],
    configs: [join(pi, 'mcp.json')],
    group: 'mcpServers',
    needs: '--url',
    add: (keyed) => [SERVER, '--url', MCP_URL, ...(keyed ? ['--bearer-token-env-var', KEY_NAME] : [])],
    remove: [SERVER],
  },
};

const WINDOWS = process.platform === 'win32';

/** The full path of a program on the PATH. The current folder is never searched, as Windows would. */
function which(name) {
  const endings = WINDOWS ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const folder of (process.env.PATH ?? '').split(delimiter).filter(isAbsolute)) {
    for (const ending of endings) {
      const file = join(folder, name + ending);
      try {
        accessSync(file, constants.X_OK);
        if (statSync(file).isFile()) return file;
      } catch {
        // Not here.
      }
    }
  }
  return undefined;
}

/** Runs an agent's own program. It never sees the key, so it cannot save it. */
export function run(agent, args) {
  const file = which(agent.command);
  const { [KEY_NAME]: _, ...env } = process.env;
  // Outside any project, so that only the user's own settings count.
  const options = { encoding: 'utf8', env, cwd: tmpdir(), timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] };
  // Programs from npm are .cmd files on Windows, which only its shell can start.
  const answer =
    WINDOWS && !/\.exe$/i.test(file)
      ? spawnSync([file, ...args].map((word) => `"${word}"`).join(' '), { ...options, shell: true })
      : spawnSync(file, args, options);
  return { ok: answer.status === 0, out: `${answer.stdout ?? ''}${answer.stderr ?? ''}`, stdout: answer.stdout ?? '' };
}

export const detected = (agent) => Boolean(which(agent.command)) || agent.traces.some((path) => existsSync(path));

/** Whether its own command can add our server. Asking for help is safe with every version. */
export const canAdd = (agent) =>
  Boolean(which(agent.command) && run(agent, ['mcp', 'add', '--help']).out.includes(agent.needs));
export const canRemove = (agent) => Boolean(agent.remove && which(agent.command));

/** The server called "litescrape" in the agent's user settings: its address, how it signs in and its file. */
export function server(agent) {
  if (agent.get) {
    if (!which(agent.command)) {
      if (agent.traces.some((path) => existsSync(path))) throw new Error(`the "${agent.command}" command is missing`);
      return null;
    }
    const { ok, stdout, out } = run(agent, agent.get);
    if (!ok && /No MCP server/i.test(out)) return null;
    if (!ok) throw new Error(out.trim());
    const { url, command, bearer_token_env_var } = JSON.parse(stdout).transport;
    return { url: url ?? command, auth: bearer_token_env_var ?? null };
  }
  for (const file of agent.configs.filter(existsSync)) {
    const text = readFileSync(file, 'utf8');
    const entry = text.trim() ? parse(text)?.[agent.group]?.[SERVER] : undefined;
    if (entry) {
      const { url, command, headers } = entry;
      return { url: url ?? String(command), auth: headers ? JSON.stringify(headers) : null, file };
    }
  }
  return null;
}
