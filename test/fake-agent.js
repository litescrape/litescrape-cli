// Stands in for the agents' own programs: writes the settings each of them was seen to write on 2026-12-27.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const [name, mcp, action, ...args] = process.argv.slice(2);
const CONFIGS = {
  claude: ['.claude.json', 'mcpServers'],
  codex: ['.codex/config.json', 'mcp_servers'],
  gemini: ['.gemini/settings.json', 'mcpServers'],
  opencode: ['opencode/opencode.jsonc', 'mcp'],
  pi: ['.pi/agent/mcp.json', 'mcpServers'],
};
const [path, group] = CONFIGS[name];
const file = join(homedir(), path);
const config = { [group]: {}, ...(existsSync(file) && JSON.parse(readFileSync(file, 'utf8'))) };
const save = () => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(config, null, 2));
};
const option = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);

appendFileSync(
  join(homedir(), 'agent-calls'),
  `${name} ${[mcp, action, ...args].join(' ')} key=${process.env.LITESCRAPE_API_KEY}\n`,
);
if (process.env.OLD_AGENT) {
  console.log('Usage: agent [prompt]');
} else if (args[0] === '--help') {
  console.log('--transport --url --scope');
} else if (action === 'get') {
  const found = config[group].litescrape;
  if (!found) {
    console.error("Error: No MCP server named 'litescrape' found.");
    process.exit(1);
  }
  console.log(JSON.stringify({ transport: found }));
} else if (action === 'add') {
  const url = args.find((word) => word.startsWith('http') && word !== 'http');
  if (name === 'claude' && config[group].litescrape) process.exit(1);
  const bearer = option('--bearer-token-env-var');
  const [header, value] = option('--header')?.split(/(?::\s|=)/) ?? [];
  config[group].litescrape = {
    url,
    ...(header && { headers: { [header]: value } }),
    ...(bearer && {
      bearer_token_env_var: bearer,
      ...(name === 'pi' && { headers: { Authorization: `Bearer \${${bearer}}` } }),
    }),
  };
  save();
} else if (action === 'remove' && config[group].litescrape) {
  delete config[group].litescrape;
  save();
} else {
  process.exit(1);
}
